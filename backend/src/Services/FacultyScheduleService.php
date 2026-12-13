<?php

namespace App\Services;

use App\Auth\AuthenticatedUser;
use App\Database\Database;
use App\Http\ApiException;
use App\Repositories\FacultyScheduleRepository;
use App\Repositories\ScheduleRepository;
use DateTimeImmutable;
use DateTimeZone;
use PDO;
use PDOException;
use Throwable;

class FacultyScheduleService
{
    private FacultyScheduleRepository $repository;
    private ScheduleRepository $scheduleRepository;

    public function __construct(
        ?FacultyScheduleRepository $repository = null,
        ?ScheduleRepository $scheduleRepository = null
    ) {
        $this->repository = $repository ?? new FacultyScheduleRepository();
        $this->scheduleRepository = $scheduleRepository ?? new ScheduleRepository();
    }

    /**
     * Everything the faculty Schedule page needs in one call:
     *  - classes:      the faculty's own weekly class schedules
     *  - reservations: student reservations that tag this faculty
     */
    public function getSchedule(AuthenticatedUser $user): array
    {
        $this->expireStalePending($user);

        return $this->run($user, function (PDO $pdo) use ($user) {
            $access = $this->repository->findUserAccess($pdo, $user->getId());

            if (!$access
                || $access['role'] !== 'faculty'
                || $access['account_status'] !== 'active') {
                throw new ApiException('Active faculty access required.', 403);
            }

            $classes = $this->repository->findClasses($pdo, $user->getId());
            if (!empty($classes)) {
                $tz = new DateTimeZone('Asia/Manila');
                $today = new DateTimeImmutable('today', $tz);
                $ids = array_map(fn (array $c) => (int) ($c['schedule_id'] ?? 0), $classes);
                $grouped = $this->scheduleRepository->findUpcomingCancellations(
                    $pdo,
                    $ids,
                    $today->format('Y-m-d'),
                    $today->modify('+7 days')->format('Y-m-d')
                );
                $classes = array_map(function (array $c) use ($grouped) {
                    $sid = (int) ($c['schedule_id'] ?? 0);
                    $c['cancellations'] = $grouped[$sid] ?? [];
                    return $c;
                }, $classes);
            }

            return [
                'classes' => $classes,
                'reservations' => $this->repository->findTaggedReservations($pdo),
            ];
        });
    }

    /**
     * Cancels pending requests that are within 1 hour of their start time.
     * Runs in its own transaction and never blocks the real request.
     */
    private function expireStalePending(AuthenticatedUser $user): void
    {
        try {
            Database::runInUserContext($user, function (PDO $pdo) {
                $this->repository->expireStalePending($pdo);
            });
        } catch (Throwable $e) {
            error_log('Auto-cancel check failed: ' . $e->getMessage());
        }
    }

    // ------------------------------------------------------------------
    // Database error translation
    // ------------------------------------------------------------------

    private function run(AuthenticatedUser $user, callable $callback): mixed
    {
        try {
            return Database::runInUserContext($user, $callback);
        } catch (PDOException $e) {
            throw $this->translate($e);
        }
    }

    /** Turns raw PostgreSQL errors into clean API errors. */
    private function translate(PDOException $e): Throwable
    {
        $state = (string) ($e->errorInfo[0] ?? $e->getCode());
        $raw = (string) ($e->errorInfo[2] ?? $e->getMessage());

        if ($state === 'P0001') {
            $message = $raw;

            if (preg_match('/ERROR:\s+(.+?)(?:\R\s*CONTEXT:|$)/s', $raw, $m)) {
                $message = trim($m[1]);
            }

            if (preg_match('/only active|unauthorized|only admin/i', $message)) {
                return new ApiException($message, 403);
            }

            return new ApiException($message, 409);
        }

        if ($state === '42501') {
            return new ApiException('You do not have permission to do this.', 403);
        }

        return $e;
    }
}