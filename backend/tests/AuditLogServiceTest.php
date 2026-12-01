<?php

namespace App\Tests;

use App\Controllers\AuditLogController;
use App\Http\ApiException;
use App\Http\Request;
use App\Services\AuditLogService;
use PHPUnit\Framework\TestCase;

class AuditLogServiceTest extends TestCase
{
    public function testAuthCategoryIsSupported(): void
    {
        $this->assertContains('AUTH', AuditLogService::CATEGORIES);
    }

    public function testLogPasswordResetRequiresAuthenticatedUser(): void
    {
        $controller = new AuditLogController(new AuditLogService());
        $request = $this->createConfiguredMock(Request::class, [
            'getUser' => null,
        ]);

        $this->expectException(ApiException::class);
        $this->expectExceptionCode(401);

        $controller->logPasswordReset($request);
    }
}
