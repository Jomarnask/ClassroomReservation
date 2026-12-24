// ===== PUP Canlalay Campus CRS Application Scripts =====

document.addEventListener('DOMContentLoaded', () => {

  /* ==========================================================================
     1. SHARED: Password Visibility Toggle (.toggle-password)
     ========================================================================== */
  const toggleButtons = document.querySelectorAll('.toggle-password');
  toggleButtons.forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const targetId = btn.dataset.target;
      const input = document.getElementById(targetId);
      if (!input) return;

      const isPassword = input.type === 'password';
      input.type = isPassword ? 'text' : 'password';

      // Visual feedback
      btn.style.opacity = isPassword ? '1' : '0.6';
    });
  });

  /* ==========================================================================
     1b. SHARED: Password Strength Meter & Institutional Email Check
     ========================================================================== */
  function initPasswordStrength() {
    const passwordInput = document.getElementById('password');
    const strengthBar = document.getElementById('strengthBar');
    const strengthLabel = document.getElementById('strengthLabel');
    if (!passwordInput || !strengthBar || !strengthLabel) return;

    function calculateStrength(pwd) {
      let score = 0;
      if (pwd.length >= 8) score++;
      if (pwd.length >= 12) score++;
      if (/[a-z]/.test(pwd)) score++;
      if (/[A-Z]/.test(pwd)) score++;
      if (/\d/.test(pwd)) score++;
      if (/[^A-Za-z0-9]/.test(pwd)) score++;
      return { score };
    }

    passwordInput.addEventListener('input', () => {
      const value = passwordInput.value;
      const strength = calculateStrength(value);

      strengthBar.classList.remove('strength-weak', 'strength-medium', 'strength-strong');

      if (value.length === 0) {
        strengthBar.style.width = '0%';
        strengthLabel.textContent = 'Strong Entropy';
        strengthLabel.className = 'text-xs text-gray-400';
        return;
      }

      if (strength.score <= 2) {
        strengthBar.style.width = '33%';
        strengthBar.classList.add('strength-weak');
        strengthLabel.textContent = 'Weak Entropy';
        strengthLabel.className = 'text-xs text-red-500';
      } else if (strength.score <= 4) {
        strengthBar.style.width = '66%';
        strengthBar.classList.add('strength-medium');
        strengthLabel.textContent = 'Moderate Entropy';
        strengthLabel.className = 'text-xs text-yellow-600';
      } else {
        strengthBar.style.width = '100%';
        strengthBar.classList.add('strength-strong');
        strengthLabel.textContent = 'Strong Entropy';
        strengthLabel.className = 'text-xs text-green-600';
      }
    });
  }

  function isInstitutionalEmail(email) {
    const lower = String(email || '').trim().toLowerCase();
    return lower.endsWith('@iskolarngbayan.pup.edu.ph') || lower.endsWith('@pup.edu.ph');
  }

  /* ==========================================================================
     2. SIGN-UP PAGE SPECIFIC SCRIPTS (unchanged)
     ========================================================================== */
  const signupForm = document.getElementById('signupForm');
  if (signupForm) {
    const signupRoleButtons = document.querySelectorAll('#roleSelector .role-btn');
    const studentNumberField = document.getElementById('studentNumberField');
    const studentAcademicFields = document.getElementById('studentAcademicFields');
    const signupInfoText = document.getElementById('infoText');

    if (signupRoleButtons.length > 0) {
      const signupRoleConfigs = {
        student: {
          info: `Use your official <strong>@iskolarngbayan.pup.edu.ph</strong> webmail for registration.`
        },
        faculty: {
          info: `Faculty accounts must use their official <strong>@pup.edu.ph</strong> webmail for registration.`
        },
        admin: {
          info: `Admin accounts require approval from the PUP Canlalay Campus Administration. Use your official <strong>@pup.edu.ph</strong> webmail.`
        }
      };

      signupRoleButtons.forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          signupRoleButtons.forEach(b => b.classList.remove('active'));
          btn.classList.add('active');

          const role = btn.dataset.role;
          const hideStudent = role !== 'student';

          if (studentNumberField) studentNumberField.classList.toggle('hidden', hideStudent);
          if (studentAcademicFields) studentAcademicFields.classList.toggle('hidden', hideStudent);

          if (signupInfoText && signupRoleConfigs[role]) {
            signupInfoText.innerHTML = signupRoleConfigs[role].info;
          }
        });
      });
    }

    initPasswordStrength();

    const NAME_PART_RE = /^[A-Za-z\u00C0-\u024F]+\.?(?:[ '-][A-Za-z\u00C0-\u024F]+\.?)*$/;
    const SUFFIX_RE = /^[A-Za-z]+(?:[ .-][A-Za-z]+)*\.?$/;
    const NAME_LIVE_ALLOWED_RE = /^[A-Za-z\u00C0-\u024F .'-]*$/;
    const SUFFIX_LIVE_ALLOWED_RE = /^[A-Za-z .-]*$/;

    function validateNameFieldLive(value, label, opts) {
      const o = opts || {};
      const raw = String(value || '');
      if (!raw.trim()) return '';

      if (o.suffixOnly) {
        if (raw.trim().length > 10) return 'Suffix must not exceed 10 characters.';
        if (!SUFFIX_LIVE_ALLOWED_RE.test(raw) || /\.\.|--| {2,}|[.-]{2,}/.test(raw)) {
          return 'Suffix may only contain letters and an optional period (e.g. JR., SR., II, III).';
        }
        return '';
      }

      if (raw.trim().length > 60) return `${label} must not exceed 60 characters.`;
      if (!NAME_LIVE_ALLOWED_RE.test(raw) || /''|--|\.\.|['-]{2,}|\.['-]/.test(raw)) {
        return `${label} may only contain letters, spaces, hyphens (-), apostrophes ('), and periods (.). Numbers and special symbols are not allowed.`;
      }
      return '';
    }

    function validateNameField(value, label, opts) {
      const o = opts || {};
      const cleaned = String(value || '').trim().replace(/\s+/g, ' ');
      if (!cleaned) {
        return o.required ? `${label} is required.` : '';
      }
      if (o.suffixOnly) {
        if (cleaned.length > 10) return 'Suffix must not exceed 10 characters.';
        if (!SUFFIX_RE.test(cleaned)) {
          return 'Suffix may only contain letters and an optional period (e.g. JR., SR., II, III).';
        }
        return '';
      }
      if (cleaned.length > 60) return `${label} must not exceed 60 characters.`;
      if (!NAME_PART_RE.test(cleaned)) {
        return `${label} may only contain letters, spaces, hyphens (-), apostrophes ('), and periods (.). Numbers and special symbols are not allowed.`;
      }
      return '';
    }

    function setFieldError(inputEl, errEl, msg) {
      if (inputEl) {
        inputEl.classList.toggle('border-rose-500', !!msg);
        inputEl.classList.toggle('border-gray-300', !msg);
      }
      if (errEl) {
        errEl.textContent = msg || '';
        errEl.classList.toggle('hidden', !msg);
      }
    }

    const nameFieldSpecs = [
      { id: 'lastName', errId: 'lastNameErr', label: 'Surname', required: true, suffixOnly: false },
      { id: 'firstName', errId: 'firstNameErr', label: 'First Name', required: true, suffixOnly: false },
      { id: 'middleName', errId: 'middleNameErr', label: 'Middle Name', required: false, suffixOnly: false },
      { id: 'suffix', errId: 'suffixErr', label: 'Suffix', required: false, suffixOnly: true }
    ];

    nameFieldSpecs.forEach(spec => {
      const el = document.getElementById(spec.id);
      const errEl = document.getElementById(spec.errId);
      if (!el) return;

      el.addEventListener('blur', () => {
        el.value = el.value.trim().replace(/\s+/g, ' ');
        const msg = validateNameField(el.value, spec.label, spec);
        setFieldError(el, errEl, msg);
      });

      el.addEventListener('input', () => {
        const msg = validateNameFieldLive(el.value, spec.label, { suffixOnly: spec.suffixOnly });
        setFieldError(el, errEl, msg);
      });
    });

    // Form submission with Supabase Auth Integration
    signupForm.addEventListener('submit', async (e) => {
      e.preventDefault();

      let firstErrorMsg = '';
      let firstErrorEl = null;

      nameFieldSpecs.forEach(spec => {
        const el = document.getElementById(spec.id);
        const errEl = document.getElementById(spec.errId);
        if (!el) return;
        el.value = el.value.trim().replace(/\s+/g, ' ');
        const msg = validateNameField(el.value, spec.label, spec);
        setFieldError(el, errEl, msg);
        if (msg && !firstErrorMsg) {
          firstErrorMsg = msg;
          firstErrorEl = el;
        }
      });

      if (firstErrorMsg) {
        if (firstErrorEl) firstErrorEl.focus();
        crsModal.warning(firstErrorMsg, { title: 'Invalid Name Format' });
        return;
      }

      const rawLast = document.getElementById('lastName')?.value.trim() || '';
      const rawFirst = document.getElementById('firstName')?.value.trim() || '';
      const rawMiddle = document.getElementById('middleName')?.value.trim() || '';
      const rawSuffix = document.getElementById('suffix')?.value.trim() || '';

      const lastName = rawLast.replace(/\s+/g, ' ').toUpperCase();
      const firstName = rawFirst.replace(/\s+/g, ' ').toUpperCase();
      const middleName = rawMiddle ? rawMiddle.replace(/\s+/g, ' ').toUpperCase() : '';
      const suffix = rawSuffix ? rawSuffix.replace(/\s+/g, ' ').toUpperCase() : '';
      const middleInitial = middleName ? middleName.charAt(0) + '.' : '';

      const fullName = lastName + ', ' + firstName
        + (middleInitial ? ' ' + middleInitial : '')
        + (suffix ? ', ' + suffix : '');

      const studentNumber = document.getElementById('studentNumber')?.value.trim();
      const email = document.getElementById('email')?.value.trim();
      const password = document.getElementById('password')?.value;
      const confirmPassword = document.getElementById('confirmPassword')?.value;
      const program = document.getElementById('program')?.value;
      const rawYearLevel = document.getElementById('yearLevel')?.value;
      const rawSection = document.getElementById('section')?.value;
      const terms = document.getElementById('terms')?.checked;

      const activeBtn = document.querySelector('#roleSelector .role-btn.active');
      const role = activeBtn?.dataset?.role || 'student';

      if (password !== confirmPassword) {
        crsModal.warning('Passwords do not match.', { title: 'Validation Error' });
        return;
      }

      if (!terms) {
        crsModal.warning('Please agree to the Terms of Service and Privacy Policy.', { title: 'Terms Required' });
        return;
      }

      // Institutional Email Domain Enforcement
      const lowerEmail = email.toLowerCase();
      if (role === 'student' && !lowerEmail.endsWith('@iskolarngbayan.pup.edu.ph')) {
        crsModal.warning('Student accounts must use an official @iskolarngbayan.pup.edu.ph webmail address.', { title: 'Invalid Email' });
        return;
      }
      if ((role === 'faculty' || role === 'admin') && !lowerEmail.endsWith('@pup.edu.ph')) {
        crsModal.warning(`${role === 'admin' ? 'Admin' : 'Faculty'} accounts must use an official @pup.edu.ph webmail address.`, { title: 'Invalid Email' });
        return;
      }

      // Parse year level and section into smallint digits
      const yearLevel = role === 'student' ? parseInt(rawYearLevel, 10) || null : null;
      const section = role === 'student' ? parseInt(rawSection, 10) || null : null;

      try {
        const { data, error } = await supabaseClient.auth.signUp({
          email: email,
          password: password,
          options: {
            data: {
              full_name: fullName,
              last_name: lastName,
              first_name: firstName,
              middle_name: middleName || null,
              suffix: suffix || null,
              student_number: role === 'student' ? studentNumber : 'N/A',
              role: role,
              program: role === 'student' ? program : null,
              year_level: yearLevel,
              section: section,
            }
          }
        });

        if (error) {
          crsModal.error(`Registration Error: ${error.message}`);
          return;
        }

        await crsModal.success('Registration submitted! Your account will be active once an admin approves it.', { title: 'Registration Complete' });
        window.location.href = 'login.html';

      } catch (err) {
        console.error('Unexpected Signup Error:', err);
        crsModal.error(`An error occurred during registration: ${err.message || err}`);
      }
    });
  }

  /* ==========================================================================
     3. LOGIN PAGE SPECIFIC SCRIPTS
     ========================================================================== */
  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    const loginRoleButtons = document.querySelectorAll('#roleSelector .role-btn, #roleSelector .role-tab');
    const loginInfoText = document.getElementById('infoText');
    const loginIdLabel = document.getElementById('loginIdLabel') || document.querySelector('label[for="pupWebmail"]');
    const loginIdInput = document.getElementById('pupWebmail');

    const roleConfigs = {
      student: {
        label: 'PUP Webmail',
        placeholder: 'e.g. student@iskolarngbayan.pup.edu.ph',
        info: 'Use your registered <strong>PUP Webmail</strong> to sign in.'
      },
      faculty: {
        label: 'PUP Faculty Webmail',
        placeholder: 'e.g. faculty.canlalay@pup.edu.ph',
        info: 'Faculty accounts authenticate via PUP webmail <strong>@pup.edu.ph</strong>.'
      },
      admin: {
        label: 'PUP Administrator Webmail',
        placeholder: 'e.g. admin.canlalay@pup.edu.ph',
        info: 'Authorized Administrators & IT Staff portal access.'
      }
    };

    if (loginRoleButtons.length > 0) {
      loginRoleButtons.forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          loginRoleButtons.forEach(b => b.classList.remove('active'));
          btn.classList.add('active');

          const role = btn.dataset.role;
          const config = roleConfigs[role];

          if (config) {
            if (loginInfoText) loginInfoText.innerHTML = config.info;
            if (loginIdLabel) loginIdLabel.textContent = config.label;
            if (loginIdInput) loginIdInput.placeholder = config.placeholder;
          }
        });
      });
    }

    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();

      const userInput = loginIdInput?.value?.trim();
      const pwdVal = document.getElementById('password')?.value;

      if (!userInput || !pwdVal) {
        crsModal.warning('Please enter your credentials.', { title: 'Missing Credentials' });
        return;
      }

      let authEmail = userInput;

      // If user typed a Student Number instead of an Email, resolve it from public.users
      if (!userInput.includes('@')) {
        const { data: userRecord, error: dbError } = await supabaseClient
          .from('users')
          .select('pup_webmail')
          .eq('student_number', userInput)
          .maybeSingle();

        if (dbError || !userRecord) {
          crsModal.error('No account found matching that Student Number.');
          return;
        }

        authEmail = userRecord.pup_webmail;
      }

      try {
        const { data, error } = await supabaseClient.auth.signInWithPassword({
          email: authEmail,
          password: pwdVal,
        });

        if (error) {
          console.error('Login error:', error.status, error.code, error.message);
          crsModal.error(`Login Failed: ${error.message}`);
          return;
        }

        // Read the REAL role from the database (not from the button, not from metadata)
        const { data: profile, error: profileError } = await supabaseClient
          .from('users')
          .select('role, account_status')
          .eq('user_id', data.user.id)
          .maybeSingle();

        if (profileError || !profile) {
          console.error('Profile lookup failed:', profileError);
          await supabaseClient.auth.signOut();
          crsModal.error('No profile found for this account. Please contact the administrator.');
          return;
        }

        const status = String(profile.account_status).toLowerCase();
        if (status !== 'active') {
          await supabaseClient.auth.signOut();
          const msgs = {
            pending: 'Your account is awaiting admin approval.',
            rejected: 'Your registration was declined. Please contact the administrator.',
            inactive: 'Your account has been deactivated. Please contact the administrator.'
          };
          crsModal.warning(msgs[status] || 'Your account is not active.', { title: 'Account Inactive' });
          return;
        }

        // The role button the user clicked must match the real role
        const activeBtn = document.querySelector('#roleSelector .role-btn.active, #roleSelector .role-tab.active');
        const selectedRole = activeBtn?.dataset?.role;
        const realRole = String(profile.role).toLowerCase();

        if (selectedRole && selectedRole !== realRole) {
          await supabaseClient.auth.signOut();
          crsModal.error(`This account is registered as ${realRole}, not ${selectedRole}. Please select the correct role.`, { title: 'Role Mismatch' });
          return;
        }

        // Clear any stale values from the old version; the dashboard no longer uses them
        localStorage.removeItem('user_role');
        localStorage.removeItem('pup_user');
        localStorage.removeItem('demoRole');

        await crsModal.success('Login Successful! Redirecting to dashboard...', { title: 'Welcome Back!' });
        window.location.replace('dashboard.html');

      } catch (err) {
        console.error('Unexpected Login Error:', err);
        crsModal.error('An error occurred during login. Please try again.');
      }
    });
  }

  function startButtonCooldown(btn, labelEl, idleText, seconds) {
    let remaining = seconds;
    if (btn) btn.disabled = true;
    if (labelEl) labelEl.textContent = `Resend in ${remaining}s`;

    const timer = setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        clearInterval(timer);
        if (btn) btn.disabled = false;
        if (labelEl) labelEl.textContent = idleText;
        return;
      }
      if (labelEl) labelEl.textContent = `Resend in ${remaining}s`;
    }, 1000);

    return timer;
  }

  /* ==========================================================================
     4. FORGOT PASSWORD PAGE SPECIFIC SCRIPTS
     ========================================================================== */
  const forgotPasswordForm = document.getElementById('forgotPasswordForm');
  if (forgotPasswordForm) {
    const emailInput = document.getElementById('pupWebmail');
    const sendBtn = document.getElementById('sendResetBtn');
    const sendBtnText = document.getElementById('sendResetBtnText');

    forgotPasswordForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = emailInput?.value?.trim() || '';

      if (!isInstitutionalEmail(email)) {
        crsModal.warning(
          'Please enter a valid @iskolarngbayan.pup.edu.ph or @pup.edu.ph webmail address.',
          { title: 'Invalid Email' }
        );
        return;
      }

      if (sendBtn) sendBtn.disabled = true;
      if (sendBtnText) sendBtnText.textContent = 'Sending...';

      try {
        const { error } = await supabaseClient.auth.resetPasswordForEmail(email);

        if (error && error.status === 429) {
          crsModal.warning('Too many reset requests. Please wait a minute before trying again.', { title: 'Rate Limit Reached' });
          startButtonCooldown(sendBtn, sendBtnText, 'Send Verification Code', 60);
          return;
        }

        sessionStorage.setItem('pup_reset_email', email);
        sessionStorage.setItem('pup_reset_sent_at', String(Date.now()));
        window.location.href = 'reset-password.html?sent=1';
      } catch (err) {
        console.error('Forgot Password Error:', err);
        if (sendBtn) sendBtn.disabled = false;
        if (sendBtnText) sendBtnText.textContent = 'Send Verification Code';
        crsModal.error('Unable to send reset request right now. Please try again later.');
      }
    });
  }

  /* ==========================================================================
     5. RESET PASSWORD PAGE SPECIFIC SCRIPTS (6-digit OTP)
     ========================================================================== */
  const resetPasswordForm = document.getElementById('resetPasswordForm');
  if (resetPasswordForm) {
    const emailInput = document.getElementById('pupWebmail');
    const otpInput = document.getElementById('otpCode');
    const resendBtn = document.getElementById('resendOtpBtn');
    const sentBanner = document.getElementById('otpSentBanner');
    const pwdInput = document.getElementById('password');
    const confirmInput = document.getElementById('confirmPassword');
    const pwdErrorEl = document.getElementById('passwordError');
    const submitBtn = document.getElementById('resetSubmitBtn');

    initPasswordStrength();

    const savedEmail = sessionStorage.getItem('pup_reset_email');
    if (savedEmail && emailInput && !emailInput.value) {
      emailInput.value = savedEmail;
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get('sent') === '1' && sentBanner) {
      sentBanner.classList.remove('hidden');
      const sentAt = Number(sessionStorage.getItem('pup_reset_sent_at') || 0);
      const elapsed = Math.floor((Date.now() - sentAt) / 1000);
      if (elapsed >= 0 && elapsed < 60 && resendBtn) {
        startButtonCooldown(resendBtn, resendBtn, 'Resend Code', 60 - elapsed);
      }
    }

    if (otpInput) {
      otpInput.addEventListener('input', () => {
        otpInput.value = otpInput.value.replace(/\D/g, '').slice(0, 8);
      });
    }

    if (resendBtn) {
      resendBtn.addEventListener('click', async () => {
        const email = emailInput?.value?.trim() || '';
        if (!isInstitutionalEmail(email)) {
          crsModal.warning(
            'Please enter your @iskolarngbayan.pup.edu.ph or @pup.edu.ph webmail address first.',
            { title: 'Invalid Email' }
          );
          return;
        }

        resendBtn.disabled = true;
        resendBtn.textContent = 'Sending...';
        try {
          const { error } = await supabaseClient.auth.resetPasswordForEmail(email);
          if (error && error.status === 429) {
            crsModal.warning('Too many reset requests. Please wait a minute before trying again.', { title: 'Rate Limit Reached' });
          } else if (sentBanner) {
            sentBanner.classList.remove('hidden');
          }
          sessionStorage.setItem('pup_reset_email', email);
          sessionStorage.setItem('pup_reset_sent_at', String(Date.now()));
          startButtonCooldown(resendBtn, resendBtn, 'Resend Code', 60);
        } catch (err) {
          console.error('Resend OTP Error:', err);
          resendBtn.disabled = false;
          resendBtn.textContent = 'Resend Code';
          crsModal.error('Unable to resend code right now. Please try again.');
        }
      });
    }

    if (confirmInput && pwdInput && pwdErrorEl) {
      confirmInput.addEventListener('input', () => {
        const mismatch = confirmInput.value.length > 0 && pwdInput.value !== confirmInput.value;
        pwdErrorEl.classList.toggle('hidden', !mismatch);
      });
    }

    let verifiedRecoveryEmail = null;

    resetPasswordForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = emailInput?.value?.trim() || '';
      const otpCode = otpInput?.value?.trim() || '';
      const newPassword = pwdInput?.value || '';
      const confirmPassword = confirmInput?.value || '';

      if (!isInstitutionalEmail(email)) {
        crsModal.warning(
          'Please enter a valid @iskolarngbayan.pup.edu.ph or @pup.edu.ph webmail address.',
          { title: 'Invalid Email' }
        );
        return;
      }

      if (!/^\d{8}$/.test(otpCode) && verifiedRecoveryEmail !== email) {
        crsModal.warning('Please enter the 8-digit verification code sent to your email.', { title: 'Invalid Code' });
        return;
      }

      if (newPassword.length < 8) {
        crsModal.warning('Password must be at least 8 characters long.', { title: 'Weak Password' });
        return;
      }

      if (newPassword !== confirmPassword) {
        if (pwdErrorEl) pwdErrorEl.classList.remove('hidden');
        crsModal.warning('Passwords do not match.', { title: 'Validation Error' });
        return;
      }

      if (submitBtn) submitBtn.disabled = true;

      try {
        // Verify the 6-digit recovery OTP first (skip if already verified for this email on retry)
        if (verifiedRecoveryEmail !== email) {
          const { error: otpError } = await supabaseClient.auth.verifyOtp({
            email: email,
            token: otpCode,
            type: 'recovery',
          });

          if (otpError) {
            if (submitBtn) submitBtn.disabled = false;
            crsModal.error(`Invalid or expired verification code: ${otpError.message}`);
            return;
          }
          verifiedRecoveryEmail = email;
        }

        const { error: updateError } = await supabaseClient.auth.updateUser({ password: newPassword });

        if (updateError) {
          if (submitBtn) submitBtn.disabled = false;
          crsModal.error(`Failed to update password: ${updateError.message}`);
          return;
        }

        // Best-effort audit log while recovery session is still active
        if (window.api?.auditLogs?.logPasswordReset) {
          try {
            await window.api.auditLogs.logPasswordReset();
          } catch (logErr) {
            console.warn('Password reset audit log skipped:', logErr);
          }
        }

        sessionStorage.removeItem('pup_reset_email');
        sessionStorage.removeItem('pup_reset_sent_at');
        await supabaseClient.auth.signOut();
        await crsModal.success(
          'Your password has been updated. Please log in with your new password.',
          { title: 'Password Updated' }
        );
        window.location.replace('login.html');
      } catch (err) {
        console.error('Reset Password Error:', err);
        if (submitBtn) submitBtn.disabled = false;
        crsModal.error('An unexpected error occurred while updating your password.');
      }
    });
  }

  // Mobile Navigation Toggle
  const mobileMenuBtn = document.getElementById('mobileMenuBtn');
  const mobileMenu = document.getElementById('mobileMenu');

  if (mobileMenuBtn && mobileMenu) {
    mobileMenuBtn.addEventListener('click', () => {
      mobileMenu.classList.toggle('hidden');
    });
  }

});