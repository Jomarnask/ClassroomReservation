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

    // Form submission with Supabase Auth Integration
    signupForm.addEventListener('submit', async (e) => {
      e.preventDefault();

      const fullName = document.getElementById('fullName')?.value.trim();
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

  /* ==========================================================================
     4. FORGOT PASSWORD PAGE SPECIFIC SCRIPTS
     ========================================================================== */
  const forgotPasswordForm = document.getElementById('forgotPasswordForm');
  if (forgotPasswordForm) {
    const emailInput = document.getElementById('pupWebmail');
    const sendBtn = document.getElementById('sendResetBtn');
    const sendBtnText = document.getElementById('sendResetBtnText');
    const statusBanner = document.getElementById('resetRequestBanner');
    const statusMsg = document.getElementById('resetRequestMessage');
    let cooldownTimer = null;

    function startCooldown(seconds) {
      if (cooldownTimer) clearInterval(cooldownTimer);
      let remaining = seconds;
      if (sendBtn) sendBtn.disabled = true;
      if (sendBtnText) sendBtnText.textContent = `Resend available in ${remaining}s`;

      cooldownTimer = setInterval(() => {
        remaining--;
        if (remaining <= 0) {
          clearInterval(cooldownTimer);
          cooldownTimer = null;
          if (sendBtn) sendBtn.disabled = false;
          if (sendBtnText) sendBtnText.textContent = 'Send Password Reset Link';
          return;
        }
        if (sendBtnText) sendBtnText.textContent = `Resend available in ${remaining}s`;
      }, 1000);
    }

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
        const redirectTo = new URL('reset-password.html', window.location.href).href;
        const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo });

        if (error && error.status === 429) {
          crsModal.warning('Too many reset requests. Please wait a minute before trying again.', { title: 'Rate Limit Reached' });
          startCooldown(60);
          return;
        }

        if (statusBanner && statusMsg) {
          statusMsg.textContent = 'If an account with that PUP Webmail exists, a password reset link has been sent. Please check your inbox and spam folder.';
          statusBanner.classList.remove('hidden');
        }
        startCooldown(60);
      } catch (err) {
        console.error('Forgot Password Error:', err);
        if (sendBtn) sendBtn.disabled = false;
        if (sendBtnText) sendBtnText.textContent = 'Send Password Reset Link';
        crsModal.error('Unable to send reset request right now. Please try again later.');
      }
    });
  }

  /* ==========================================================================
     5. RESET PASSWORD PAGE SPECIFIC SCRIPTS
     ========================================================================== */
  const resetPasswordForm = document.getElementById('resetPasswordForm');
  if (resetPasswordForm) {
    const loadingEl = document.getElementById('recoveryLoading');
    const invalidEl = document.getElementById('recoveryInvalid');
    const pwdInput = document.getElementById('password');
    const confirmInput = document.getElementById('confirmPassword');
    const pwdErrorEl = document.getElementById('passwordError');
    const submitBtn = document.getElementById('resetSubmitBtn');

    initPasswordStrength();

    let recoveryResolved = false;

    function showRecoveryForm() {
      if (recoveryResolved) return;
      recoveryResolved = true;
      if (loadingEl) loadingEl.classList.add('hidden');
      if (invalidEl) invalidEl.classList.add('hidden');
      resetPasswordForm.classList.remove('hidden');
    }

    function showInvalidLink() {
      if (recoveryResolved) return;
      recoveryResolved = true;
      if (loadingEl) loadingEl.classList.add('hidden');
      resetPasswordForm.classList.add('hidden');
      if (invalidEl) invalidEl.classList.remove('hidden');
    }

    const searchParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const hasUrlError = searchParams.has('error') || hashParams.has('error');

    if (hasUrlError) {
      showInvalidLink();
    } else {
      const { data: { subscription } } = supabaseClient.auth.onAuthStateChange((event, session) => {
        if (event === 'PASSWORD_RECOVERY' || (event === 'SIGNED_IN' && session)) {
          showRecoveryForm();
        }
      });

      // Allow Supabase JS to process hash / PKCE code on initial load, then check session
      setTimeout(async () => {
        if (recoveryResolved) return;
        try {
          const { data: { session } } = await supabaseClient.auth.getSession();
          if (session) {
            showRecoveryForm();
          } else {
            subscription?.unsubscribe();
            showInvalidLink();
          }
        } catch (err) {
          console.error('Recovery session check failed:', err);
          showInvalidLink();
        }
      }, 600);
    }

    if (confirmInput && pwdInput && pwdErrorEl) {
      confirmInput.addEventListener('input', () => {
        const mismatch = confirmInput.value.length > 0 && pwdInput.value !== confirmInput.value;
        pwdErrorEl.classList.toggle('hidden', !mismatch);
      });
    }

    resetPasswordForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const newPassword = pwdInput?.value || '';
      const confirmPassword = confirmInput?.value || '';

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
        const { error } = await supabaseClient.auth.updateUser({ password: newPassword });

        if (error) {
          if (submitBtn) submitBtn.disabled = false;
          crsModal.error(`Failed to update password: ${error.message}`);
          return;
        }

        // Best-effort audit log while recovery session is still active
        if (window.crsApi?.auditLogs?.logPasswordReset) {
          try {
            await window.crsApi.auditLogs.logPasswordReset();
          } catch (logErr) {
            console.warn('Password reset audit log skipped:', logErr);
          }
        }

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