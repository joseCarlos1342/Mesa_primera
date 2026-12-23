import { assertLocalTargetsOnly } from './helpers/qa-etapa3'
import { test, expect } from '@playwright/test';
import { ensureAdminState } from './helpers/admin-session';
import { requireE2EAdminCredentials } from './credentials';

/**
 * E2E tests: Admin Security Hardening.
 *
 * Covers:
 *  - Password recovery request flow
 *  - Password reset completion (client-side validation)
 *  - Admin login → MFA gate
 *  - Recovery code redemption form on MFA page
 *  - Admin security panel (authenticated, requires MFA)
 *  - Session management actions
 *
 * Requirements: Supabase local running, web dev server on :3000.
 */

const BASE = process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:3000';

test.describe('Admin Password Recovery', () => {
  test.beforeAll(() => {
    requireE2EAdminCredentials();
  });

  test('recovery page renders and accepts email submission', async ({ page }) => {
    await page.goto(`${BASE}/login/admin/recovery`);

    // Page title and form elements are visible
    await expect(page.getByRole('heading', { name: 'Restablecer acceso', exact: true })).toBeVisible();
    await expect(page.locator('input[name="email"]')).toBeVisible();

    // Recovery flow no longer renders a back-to-login link in this screen
    const backLink = page.locator('a[href="/login/admin"]');
    await expect(backLink).toHaveCount(0);

    // Submit with a valid admin email
    await page.fill('input[name="email"]', requireE2EAdminCredentials().email);
    await page.click('button[type="submit"]');

    // Should show either success or a backend error message, but not leave the flow hanging
    await expect(
      page.getByText(/revisa tu correo|rate limit|email rate limit exceeded|correo inválido/i)
    ).toBeVisible({ timeout: 10_000 });
  });

  test('recovery page shows invalid link error from query param', async ({ page }) => {
    await page.goto(`${BASE}/login/admin/recovery?error=invalid_or_expired_link`);

    await expect(page.locator('text=expiró')).toBeVisible();
  });

  test('admin login page has recovery link', async ({ page }) => {
    await page.goto(`${BASE}/login/admin`);

    const recoveryLink = page.locator('a[href="/login/admin/recovery"]');
    await expect(recoveryLink).toBeVisible();
    await expect(recoveryLink).toHaveText(/Restablecer acceso/i);
  });
});

/* ------------------------------------------------------------------ */
/*  2. Password Reset Completion (reached via email link)             */
/* ------------------------------------------------------------------ */

test.describe('Admin Password Reset Page', () => {
  test('password reset page renders form fields', async ({ page }) => {
    // This page is reached via the Supabase recovery link, but we can verify UI structure directly
    await page.goto(`${BASE}/login/admin/password`);

    await expect(page.locator('text=Definir nueva clave')).toBeVisible();
    await expect(page.locator('input[name="password"]')).toBeVisible();
    await expect(page.locator('input[name="passwordConfirm"]')).toBeVisible();
    await expect(page.locator('button[type="submit"]')).toBeVisible();
  });

  test('bloquea el cambio sin una sesión de recuperación', async ({ page }) => {
    await page.goto('/login/admin/password');
    await expect(page.getByRole('alert').filter({ hasText: 'expiró' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Actualizar contraseña' })).toBeDisabled();
  });

  test('password reset page no longer renders a back link to admin login', async ({ page }) => {
    await page.goto(`${BASE}/login/admin/password`);

    const backLink = page.locator('a[href="/login/admin"]');
    await expect(backLink).toHaveCount(0);
  });
});

/* ------------------------------------------------------------------ */
/*  3. MFA Gate — TOTP + Recovery Code Forms                          */
/* ------------------------------------------------------------------ */

test.describe('Admin MFA Page', () => {
  test('MFA page renders TOTP and recovery code sections', async ({ page }) => {
    await page.goto(`${BASE}/login/admin/mfa`);

    // TOTP section
    await expect(page.locator('text=Verificación 2FA')).toBeVisible();
    const totpInput = page.locator('input[maxlength="6"]').first();
    await expect(totpInput).toBeVisible();

    // Recovery code section
    await expect(page.getByRole('heading', { name: '¿Perdiste tu app autenticadora?' })).toBeVisible();
    const recoveryInput = page.locator('input[placeholder="ABCD-EFGH-IJKL"]');
    await expect(recoveryInput).toBeVisible();
  });

  test('TOTP verify button is disabled until 6 digits entered', async ({ page }) => {
    await page.goto(`${BASE}/login/admin/mfa`);

    const totpInput = page.locator('input[maxlength="6"]').first();
    const verifyButton = page.locator('button:has-text("Verificar Código")');

    // Button should be disabled with empty input
    await expect(verifyButton).toBeDisabled();

    // Type 5 digits — still disabled
    await totpInput.fill('12345');
    await expect(verifyButton).toBeDisabled();

    // Type 6 digits — enabled
    await totpInput.fill('123456');
    await expect(verifyButton).toBeEnabled();
  });

  test('recovery code input uppercases text', async ({ page }) => {
    await page.goto(`${BASE}/login/admin/mfa`);

    const recoveryInput = page.locator('input[placeholder="ABCD-EFGH-IJKL"]');
    await recoveryInput.fill('abcd-efgh-jklm');
    await expect(recoveryInput).toHaveValue('ABCD-EFGH-JKLM');
  });

  test('TOTP rechaza el código sin una sesión iniciada', async ({ page }) => {
    await page.goto(`${BASE}/login/admin/mfa`);

    const totpInput = page.locator('input[maxlength="6"]').first();
    await totpInput.fill('000000');

    const verifyButton = page.locator('button:has-text("Verificar Código")');
    await verifyButton.click();

    // Should show an error (no valid session or wrong code)
    await expect(page.getByRole('alert').filter({ hasText: 'Sesión inválida' })).toBeVisible();
  });

  test('recovery code rechaza el código sin una sesión iniciada', async ({ page }) => {
    await page.goto(`${BASE}/login/admin/mfa`);

    const recoveryInput = page.locator('input[placeholder="ABCD-EFGH-IJKL"]');
    await recoveryInput.fill('XXXX-YYYY-ZZZZ');

    const redeemButton = page.getByRole('button', { name: 'Usar código de recuperación' });
    await redeemButton.click();

    await expect(page.getByRole('alert').filter({ hasText: 'Sesión inválida' })).toBeVisible();
  });
});

/* ------------------------------------------------------------------ */
/*  4. Admin Security Panel (requires authenticated admin + MFA)      */
/* ------------------------------------------------------------------ */

test.describe('Admin Security Panel', () => {
  test('unauthenticated user is redirected from /admin/security', async ({ page }) => {
    await page.goto(`${BASE}/admin/security`);

    // Should redirect to login or MFA
    await page.waitForURL(/\/login/, { timeout: 10_000 });
    expect(page.url()).toMatch(/\/login/);
  });

});

test.describe('Seguridad con segundo factor verificado', () => {
  test.use({
    storageState: async ({ browser, baseURL }, use) => use(await ensureAdminState(browser, baseURL)),
  });

  test('la cuarta exportación en un minuto recibe 429 sin datos del panel', async ({ request }) => {
    assertLocalTargetsOnly()
    const path = '/api/admin/recovery/export?status=closed'
    for (let index = 0; index < 3; index++) {
      const allowed = await request.get(path, { maxRedirects: 0 })
      expect(allowed.status()).toBe(200)
      expect(allowed.headers()['content-type']).toContain('text/csv')
    }
    const denied = await request.get(path, { maxRedirects: 0 })
    expect(denied.status()).toBe(429)
    expect(Number(denied.headers()['retry-after'])).toBeGreaterThan(0)
    expect(await denied.json()).toEqual({ error: 'Demasiadas exportaciones. Inténtalo de nuevo más tarde.' })
  })

  test('el panel enlaza la sección de seguridad', async ({ page }) => {
    await page.goto('/admin');
    await expect(page.locator('a[href="/admin/security"]:visible').first()).toBeVisible();
  });

  test('rechaza contraseñas distintas y muestra la entrada de segundo factor', async ({ page }) => {
    await page.goto('/login/admin/password');
    await expect(page.getByLabel('Código de la app autenticadora')).toBeVisible();
    await page.fill('input[name="password"]', 'NuevaClave123');
    await page.fill('input[name="passwordConfirm"]', 'OtraClave456');
    await page.getByRole('button', { name: 'Actualizar contraseña' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Las contraseñas no coinciden' })).toBeVisible();
  });

  test('panel renders all 5 security sections', async ({ page }) => {
    await page.goto(`${BASE}/admin/security`);

    // Email change section
    await expect(page.locator('text=Cambio endurecido de email')).toBeVisible();

    // Password recovery section
    await expect(page.locator('text=Recuperación controlada')).toBeVisible();

    // TOTP reset section
    await expect(page.locator('text=Restablecer factor')).toBeVisible();

    // Recovery codes section
    await expect(page.locator('text=Respaldo de MFA')).toBeVisible();

    // Session management section
    await expect(page.locator('text=Cierre remoto')).toBeVisible();
  });

  test('email change form requires TOTP code', async ({ page }) => {
    await page.goto(`${BASE}/admin/security`);

    const emailInput = page.locator('input[name="email"][type="email"]').first();
    const totpInput = page.locator('input[name="code"]').first();

    await expect(emailInput).toBeVisible();
    await expect(totpInput).toBeVisible();
  });

  test('recovery codes section shows active count', async ({ page }) => {
    await page.goto(`${BASE}/admin/security`);

    await expect(page.locator('text=Códigos activos:')).toBeVisible();
  });

  test('session management shows both revoke options', async ({ page }) => {
    await page.goto(`${BASE}/admin/security`);

    await expect(page.getByRole('heading', { name: 'Otras sesiones' })).toBeVisible();
    await expect(page.locator('text=Cierre total')).toBeVisible();
    await expect(page.locator('button:has-text("Revocar otras")')).toBeVisible();
    await expect(page.locator('button:has-text("Cerrar todo")')).toBeVisible();
  });
});

/* ------------------------------------------------------------------ */
/*  6. Middleware Whitelisting (public routes accessible)              */
/* ------------------------------------------------------------------ */

test.describe('Middleware Route Access', () => {
  test('/login/admin/recovery is publicly accessible', async ({ page }) => {
    const response = await page.goto(`${BASE}/login/admin/recovery`);
    expect(response?.status()).toBeLessThan(400);
    await expect(page.getByRole('heading', { name: 'Restablecer acceso', exact: true })).toBeVisible();
  });

  test('/login/admin/password is publicly accessible', async ({ page }) => {
    const response = await page.goto(`${BASE}/login/admin/password`);
    expect(response?.status()).toBeLessThan(400);
    await expect(page.locator('text=Definir nueva clave')).toBeVisible();
  });

  test('/login/admin/mfa is publicly accessible', async ({ page }) => {
    const response = await page.goto(`${BASE}/login/admin/mfa`);
    expect(response?.status()).toBeLessThan(400);
    await expect(page.locator('text=Verificación 2FA')).toBeVisible();
  });

  test('/api/auth/confirm is publicly accessible (GET)', async ({ page }) => {
    // Without valid params it may redirect, but should not 500
    const response = await page.goto(`${BASE}/api/auth/confirm?token_hash=invalid&type=email`);
    // Should redirect to recovery with error (not crash)
    expect(response?.status()).toBeLessThan(500);
  });
});

/* ------------------------------------------------------------------ */
/*  7. Navigation Flow Integration                                    */
/* ------------------------------------------------------------------ */

test.describe('Admin Security Navigation', () => {
  test('admin login navigates to recovery screen without a back link', async ({ page }) => {
    await page.goto(`${BASE}/login/admin`);
    await expect(page.getByRole('heading', { name: 'Admin', exact: true })).toBeVisible();

    await page.click('a[href="/login/admin/recovery"]');
    await page.waitForURL(/\/login\/admin\/recovery/);
    await expect(page.getByRole('heading', { name: 'Restablecer acceso', exact: true })).toBeVisible();
    await expect(page.locator('a[href="/login/admin"]')).toHaveCount(0);
  });

  test('confirm route redirects to recovery on invalid token', async ({ page }) => {
    await page.goto(`${BASE}/api/auth/confirm?token_hash=bogus&type=recovery&next=/login/admin/password`);

    // Should end up at recovery page with error param
    await page.waitForURL(/\/login\/admin\/recovery/, { timeout: 10_000 });
    await expect(page.locator('text=expiró')).toBeVisible();
  });
});
