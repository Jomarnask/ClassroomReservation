<?php

namespace App\Repositories;

use PDO;

/**
 * All SQL for reservations. Every method expects to run inside
 * Database::runInUserContext(), so Row Level Security applies to the caller.
 */
class ReservationRepository
{
    private const SELECT = "
        SELECT
            r.reservation_id,
            r.room_id,
            rm.room_number,
            rm.room_name,
            rm.floor,
            r.student_id,
            s.full_name AS student_name,
            s.pup_webmail AS student_webmail,
            s.student_number,
            s.role::text AS student_role,
            COALESCE(r.program_course, s.program_course) AS program_course,
            COALESCE(r.year_level, s.year_level) AS year_level,
            COALESCE(r.section, s.section) AS section,
            (r.program_course IS NOT NULL) AS class_booking,
            r.faculty_id,
            COALESCE(f.full_name, fu.full_name) AS faculty_name,
            r.admin_id,
            a.full_name AS admin_name,
            r.subject,
            r.reservation_date,
            r.start_time,
            r.end_time,
            r.status,
            r.admin_remarks,
            r.cancellation_remarks,
            r.cancelled_by,
            r.responded_at,
            r.created_at
        FROM public.room_reservations r
        LEFT JOIN public.rooms rm ON rm.room_id = r.room_id
        LEFT JOIN public.users s ON s.user_id = r.student_id
        LEFT JOIN public.users fu ON fu.user_id = r.faculty_id
        LEFT JOIN public.users a ON a.user_id = r.admin_id
        LEFT JOIN public.list_active_faculty() f ON f.user_id = r.faculty_id
    ";

    // ------------------------------------------------------------------
    // Reading reservations
    // ------------------------------------------------------------------

    public function findAll(PDO $pdo, array $filters = []): array
    {
        $sql = self::SELECT . ' WHERE 1 = 1';
        $params = [];

        if (isset($filters['mine_user_id'])) {
            // my own reservations, plus bookings an admin made for my class
            $sql .= ' AND (r.student_id = CAST(:mine_user_id AS uuid)'
                . ' OR public.student_in_class(r.program_course, r.year_level, r.section))';
            $params['mine_user_id'] = $filters['mine_user_id'];
        }

        if (isset($filters['student_id'])) {
            $sql .= ' AND r.student_id = CAST(:student_id AS uuid)';
            $params['student_id'] = $filters['student_id'];
        }

        if (isset($filters['status'])) {
            $sql .= ' AND r.status = CAST(:status AS public.reservation_status_type)';
            $params['status'] = $filters['status'];
        }

        if (isset($filters['room_id'])) {
            $sql .= ' AND r.room_id = :room_id';
            $params['room_id'] = $filters['room_id'];
        }

        if (isset($filters['date_from'])) {
            $sql .= ' AND r.reservation_date >= CAST(:date_from AS date)';
            $params['date_from'] = $filters['date_from'];
        }

        if (isset($filters['date_to'])) {
            $sql .= ' AND r.reservation_date <= CAST(:date_to AS date)';
            $params['date_to'] = $filters['date_to'];
        }

        $limit = (int) ($filters['limit'] ?? 200);

        $sql .= ' ORDER BY r.created_at DESC, r.reservation_id DESC LIMIT ' . $limit;

        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);

        return $stmt->fetchAll(PDO::FETCH_ASSOC);
    }

    public function findById(PDO $pdo, int $reservationId): ?array
    {
        $stmt = $pdo->prepare(self::SELECT . ' WHERE r.reservation_id = :id LIMIT 1');
        $stmt->execute(['id' => $reservationId]);

        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        return $row ?: null;
    }

    // ------------------------------------------------------------------
    // Writing reservations
    // ------------------------------------------------------------------

    /** @return int the new reservation_id */
    public function insert(PDO $pdo, array $data): int
    {
        $stmt = $pdo->prepare("
            INSERT INTO public.room_reservations (
                room_id,
                student_id,
                faculty_id,
                subject,
                reservation_date,
                start_time,
                end_time
            )
            VALUES (
                :room_id,
                CAST(:student_id AS uuid),
                CAST(:faculty_id AS uuid),
                :subject,
                CAST(:reservation_date AS date),
                CAST(:start_time AS time),
                CAST(:end_time AS time)
            )
            RETURNING reservation_id
        ");

        $stmt->execute([
            'room_id' => $data['room_id'],
            'student_id' => $data['student_id'],
            'faculty_id' => $data['faculty_id'],
            'subject' => $data['subject'],
            'reservation_date' => $data['reservation_date'],
            'start_time' => $data['start_time'],
            'end_time' => $data['end_time'],
        ]);

        return (int) $stmt->fetchColumn();
    }

    /** Calls the database function public.decide_reservation(). */
    public function decide(PDO $pdo, int $reservationId, bool $approve, ?string $reason): array
    {
        $stmt = $pdo->prepare("
            SELECT public.decide_reservation(
                :id,
                CAST(:approve AS boolean),
                CAST(:reason AS text)
            ) AS result
        ");

        $stmt->execute([
            'id' => $reservationId,
            'approve' => $approve ? 'true' : 'false',
            'reason' => $reason,
        ]);

        return json_decode((string) $stmt->fetchColumn(), true) ?: [];
    }

    /** Calls the database function public.cancel_reservation(). */
    public function cancel(PDO $pdo, int $reservationId, ?string $remarks = null): array
    {
        $stmt = $pdo->prepare('SELECT public.cancel_reservation(:id, :remarks) AS result');
        $stmt->execute([
            'id' => $reservationId,
            'remarks' => $remarks,
        ]);

        return json_decode((string) $stmt->fetchColumn(), true) ?: [];
    }

    /**
     * Cancels pending requests that reached 1 hour before their start time
     * (public.expire_stale_pending_reservations()). Returns how many were cancelled.
     */
    public function expireStalePending(PDO $pdo): int
    {
        return (int) $pdo->query('SELECT public.expire_stale_pending_reservations()')->fetchColumn();
    }

    /** The start time of the current transaction (the same value now() returns inside it). */
    public function transactionTimestamp(PDO $pdo): string
    {
        return (string) $pdo->query('SELECT transaction_timestamp()')->fetchColumn();
    }

    /**
     * Reservations that one transaction rejected or cancelled, with the student's
     * email, for the notification emails. Uses a database function because a
     * student may not read other students' emails (Row Level Security).
     * Run it on the normal backend connection, after the transaction is committed.
     */
    public function findChangesForEmail(PDO $pdo, string $stamp): array
    {
        $stmt = $pdo->prepare('SELECT * FROM public.get_reservation_email_changes(CAST(:stamp AS timestamptz))');
        $stmt->execute(['stamp' => $stamp]);

        return $stmt->fetchAll(PDO::FETCH_ASSOC);
    }

    // ------------------------------------------------------------------
    // Lookups used by the booking rules
    // ------------------------------------------------------------------

    public function findUserAccess(PDO $pdo, string $userId): ?array
    {
        $stmt = $pdo->prepare("
            SELECT role::text AS role, account_status::text AS account_status
            FROM public.users
            WHERE user_id = CAST(:id AS uuid)
            LIMIT 1
        ");
        $stmt->execute(['id' => $userId]);

        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        return $row ?: null;
    }

    public function findRoomState(PDO $pdo, int $roomId): ?array
    {
        $stmt = $pdo->prepare("
            SELECT room_id, room_number, is_active
            FROM public.rooms
            WHERE room_id = :id
            LIMIT 1
        ");
        $stmt->execute(['id' => $roomId]);

        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        return $row ?: null;
    }

    public function isActiveFaculty(PDO $pdo, string $facultyId): bool
    {
        $stmt = $pdo->prepare("
            SELECT 1
            FROM public.list_active_faculty()
            WHERE user_id = CAST(:id AS uuid)
            LIMIT 1
        ");
        $stmt->execute(['id' => $facultyId]);

        return (bool) $stmt->fetchColumn();
    }

    /**
     * Calls public.admin_create_reservation(): the booking is approved at once, assigned to
     * a class (program + year + section), and pending requests that overlap it are rejected
     * automatically.
     *
     * @return array{reservation_id:int,status:string,auto_rejected_competing_count:int}
     */
    public function createAdminReservation(PDO $pdo, array $data): array
    {
        $stmt = $pdo->prepare("
            SELECT public.admin_create_reservation(
                :room_id,
                CAST(:faculty_id AS uuid),
                CAST(:subject AS varchar),
                CAST(:reservation_date AS date),
                CAST(:start_time AS time),
                CAST(:end_time AS time),
                CAST(:program_course AS text),
                CAST(:year_level AS smallint),
                CAST(:section AS smallint)
            ) AS result
        ");

        $stmt->execute([
            'room_id' => $data['room_id'],
            'faculty_id' => $data['faculty_id'],
            'subject' => $data['subject'],
            'reservation_date' => $data['reservation_date'],
            'start_time' => $data['start_time'],
            'end_time' => $data['end_time'],
            'program_course' => $data['program_course'],
            'year_level' => $data['year_level'],
            'section' => $data['section'],
        ]);

        return json_decode((string) $stmt->fetchColumn(), true) ?: [];
    }

    /**
     * Active faculty for the "tag a faculty" dropdown. Uses a database function
     * because only admins may read other people's rows in public.users.
     */
    public function findActiveFaculty(PDO $pdo): array
    {
        $stmt = $pdo->query('SELECT user_id, full_name FROM public.list_active_faculty()');

        return $stmt->fetchAll(PDO::FETCH_ASSOC);
    }

    /**
     * Calls public.create_student_reservation(), which applies the class rules:
     *  - slot owned by another program / year level / section -> exception
     *  - slot owned by the student's own class                -> inserted as 'approved'
     *  - free slot                                            -> inserted as 'pending'
     *
     * @return array{reservation_id:int,status:string,auto_approved:bool,auto_rejected_competing_count:int}
     */
    public function createStudentReservation(PDO $pdo, array $data): array
    {
        $stmt = $pdo->prepare("
            SELECT public.create_student_reservation(
                :room_id,
                CAST(:faculty_id AS uuid),
                CAST(:subject AS varchar),
                CAST(:reservation_date AS date),
                CAST(:start_time AS time),
                CAST(:end_time AS time)
            ) AS result
        ");

        $stmt->execute([
            'room_id' => $data['room_id'],
            'faculty_id' => $data['faculty_id'],
            'subject' => $data['subject'],
            'reservation_date' => $data['reservation_date'],
            'start_time' => $data['start_time'],
            'end_time' => $data['end_time'],
        ]);

        return json_decode((string) $stmt->fetchColumn(), true) ?: [];
    }

    /**
     * An APPROVED reservation (anyone's) that overlaps the requested time.
     * Uses get_taken_slots() because students cannot see other people's
     * reservations through Row Level Security.
     */
    public function findApprovedOverlap(PDO $pdo, int $roomId, string $date, string $start, string $end): ?array
    {
        $stmt = $pdo->prepare("
            SELECT start_time, end_time
            FROM public.get_taken_slots(:room_id, CAST(:date_from AS date), CAST(:date_to AS date))
            WHERE status = 'approved'
              AND start_time < CAST(:end_time AS time)
              AND end_time > CAST(:start_time AS time)
            LIMIT 1
        ");
        $stmt->execute([
            'room_id' => $roomId,
            'date_from' => $date,
            'date_to' => $date,
            'start_time' => $start,
            'end_time' => $end,
        ]);

        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        return $row ?: null;
    }

    /**
     * An approved reservation created by an administrator that overlaps the requested time.
     * Used by admin bookings so admins can override student reservations, but not other admin bookings.
     */
    public function findApprovedAdminOverlap(PDO $pdo, int $roomId, string $date, string $start, string $end): ?array
    {
        $stmt = $pdo->prepare("
            SELECT r.start_time, r.end_time
            FROM public.room_reservations r
            JOIN public.users u ON u.user_id = r.student_id
            WHERE r.room_id = :room_id
              AND r.reservation_date = CAST(:date AS date)
              AND r.status = 'approved'
              AND u.role = 'admin'
              AND r.start_time < CAST(:end_time AS time)
              AND r.end_time > CAST(:start_time AS time)
            LIMIT 1
        ");
        $stmt->execute([
            'room_id' => $roomId,
            'date' => $date,
            'start_time' => $start,
            'end_time' => $end,
        ]);

        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        return $row ?: null;
    }

    /** One of the caller's own PENDING reservations that overlaps the requested time. */
    public function findOwnPendingOverlap(
        PDO $pdo,
        string $userId,
        int $roomId,
        string $date,
        string $start,
        string $end
    ): ?array {
        $stmt = $pdo->prepare("
            SELECT start_time, end_time
            FROM public.room_reservations
            WHERE student_id = CAST(:user_id AS uuid)
              AND room_id = :room_id
              AND reservation_date = CAST(:the_date AS date)
              AND status = 'pending'
              AND start_time < CAST(:end_time AS time)
              AND end_time > CAST(:start_time AS time)
            LIMIT 1
        ");
        $stmt->execute([
            'user_id' => $userId,
            'room_id' => $roomId,
            'the_date' => $date,
            'start_time' => $start,
            'end_time' => $end,
        ]);

        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        return $row ?: null;
    }

    /** Pending + approved slots of a room in a date range (anonymous). */
    public function takenSlots(PDO $pdo, int $roomId, string $from, string $to): array
    {
        $stmt = $pdo->prepare("
            SELECT reservation_date, start_time, end_time, status::text AS status
            FROM public.get_taken_slots(
                :room_id,
                CAST(:date_from AS date),
                CAST(:date_to AS date)
            )
        ");
        $stmt->execute([
            'room_id' => $roomId,
            'date_from' => $from,
            'date_to' => $to,
        ]);

        return $stmt->fetchAll(PDO::FETCH_ASSOC);
    }

    /** Approved reservations + uncancelled scheduled classes across all active rooms for a single date. */
    public function allRoomsApprovedSlots(PDO $pdo, string $date): array
    {
        try {
            $stmt = $pdo->prepare('SELECT room_id, reservation_date, start_time, end_time, status FROM public.get_all_rooms_occupied_slots(CAST(:the_date AS date))');
            $stmt->execute(['the_date' => $date]);

            return $stmt->fetchAll(PDO::FETCH_ASSOC);
        } catch (\PDOException $e) {
            if ((string) $e->getCode() !== '42883') {
                throw $e;
            }
        }

        $stmt = $pdo->prepare("
            SELECT
                rm.room_id,
                t.reservation_date,
                t.start_time,
                t.end_time,
                t.status::text AS status
            FROM public.rooms rm
            CROSS JOIN LATERAL public.get_taken_slots(
                rm.room_id,
                CAST(:the_date AS date),
                CAST(:the_date AS date)
            ) t
            WHERE rm.is_active = TRUE
              AND t.status::text = 'approved'

            UNION ALL

            SELECT
                s.room_id,
                CAST(:the_date AS date) AS reservation_date,
                s.start_time,
                s.end_time,
                'class'::text AS status
            FROM public.room_schedules s
            INNER JOIN public.rooms rm ON rm.room_id = s.room_id
            WHERE rm.is_active = TRUE
              AND s.is_active = TRUE
              AND LOWER(s.day_of_week) = LOWER(TRIM(to_char(CAST(:the_date AS date), 'FMDay')))
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.schedule_cancellations sc
                  WHERE sc.schedule_id = s.schedule_id
                    AND sc.cancelled_date = CAST(:the_date AS date)
              )
        ");
        $stmt->execute(['the_date' => $date]);

        return $stmt->fetchAll(PDO::FETCH_ASSOC);
    }
}