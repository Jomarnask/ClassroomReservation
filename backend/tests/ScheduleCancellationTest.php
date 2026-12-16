<?php

namespace App\Tests;

use App\Auth\AuthenticatedUser;
use App\Http\ApiException;
use App\Services\ReservationService;
use App\Services\ScheduleService;
use PHPUnit\Framework\TestCase;

class ScheduleCancellationTest extends TestCase
{
    private function dummyUser(): AuthenticatedUser
    {
        return new AuthenticatedUser('00000000-0000-0000-0000-000000000001', 'test@pup.edu.ph', 'authenticated', [], []);
    }

    public function testCancelSessionRejectsInvalidDateFormat(): void
    {
        $service = new ScheduleService();

        $this->expectException(ApiException::class);
        $this->expectExceptionCode(422);

        $service->cancelSession($this->dummyUser(), 1, ['date' => '12/01/2026', 'remarks' => 'No class']);
    }

    public function testCancelSessionRejectsEmptyRemarks(): void
    {
        $service = new ScheduleService();

        $this->expectException(ApiException::class);
        $this->expectExceptionCode(422);

        $service->cancelSession($this->dummyUser(), 1, ['remarks' => '   ']);
    }

    public function testCancelSessionRejectsOversizedRemarks(): void
    {
        $service = new ScheduleService();

        $this->expectException(ApiException::class);
        $this->expectExceptionCode(422);

        $service->cancelSession($this->dummyUser(), 1, ['remarks' => str_repeat('a', 501)]);
    }

    public function testCancelReservationRejectsEmptyRemarks(): void
    {
        $service = new ReservationService();

        $this->expectException(ApiException::class);
        $this->expectExceptionCode(422);

        $service->cancel($this->dummyUser(), 1, '  ');
    }

    public function testCancelReservationRejectsOversizedRemarks(): void
    {
        $service = new ReservationService();

        $this->expectException(ApiException::class);
        $this->expectExceptionCode(422);

        $service->cancel($this->dummyUser(), 1, str_repeat('b', 501));
    }
}
