import { AuthError, type AuthUser } from './auth';
import { displayNameFromEmail } from './profile';
import { execute } from './turso';

const OTP_LIFETIME_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const EMAIL_SEND_COOLDOWN_SECONDS = 60;
const EMAIL_SEND_LIMIT_PER_HOUR = 5;
const IP_SEND_LIMIT_PER_HOUR = 20;
// Cloudflare Workers Web Crypto caps PBKDF2 at 100,000 iterations.
// A server-side HMAC pepper adds protection if the database is compromised.
const PBKDF2_ITERATIONS = 100_000;
const PASSWORD_ATTEMPT_LIMIT = 10;
const PASSWORD_ATTEMPT_WINDOW_MINUTES = 15;
const DUMMY_PASSWORD_HASH =
  'pbkdf2-sha256-peppered$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
/** Marker for OTP-only accounts; never matches a real password verify. */
export const OTP_ONLY_PASSWORD_HASH = 'otp-only';

export type EmailAuthEnv = {
  TURSO_DATABASE_URL: string;
  TURSO_AUTH_TOKEN: string;
  RESEND_API_KEY: string;
  EMAIL_FROM: string;
  OTP_SECRET: string;
  /** Play review demo email (optional). */
  PLAY_REVIEW_EMAIL?: string;
  /** Fixed 6-digit OTP for the demo email (optional secret). */
  PLAY_REVIEW_OTP?: string;
};

type ChallengePurpose = 'register' | 'login';

type Challenge = {
  id: string;
  email: string;
  purpose: ChallengePurpose;
  otpHash: string;
  passwordHash: string | null;
  name: string | null;
  expiresAt: string;
  attempts: number;
  consumedAt: string | null;
};

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function validateEmail(value: string): string {
  const email = normalizeEmail(value);
  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new AuthError(400, 'Enter a valid email address');
  }
  return email;
}

function validatePassword(password: string): void {
  if (!password) {
    throw new AuthError(400, 'Password is required');
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function passwordKeyMaterial(password: string, pepper: string): Promise<Uint8Array> {
  return base64ToBytes(await hmac(pepper, `password:${password}`));
}

async function hashPassword(password: string, pepper: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    'raw',
    await passwordKeyMaterial(password, pepper),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt,
      iterations: PBKDF2_ITERATIONS,
    },
    key,
    256
  );
  return `pbkdf2-sha256-peppered$${PBKDF2_ITERATIONS}$${bytesToBase64(
    salt
  )}$${bytesToBase64(new Uint8Array(derived))}`;
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

async function verifyPassword(
  password: string,
  stored: string,
  pepper: string
): Promise<boolean> {
  const [algorithm, iterationsRaw, saltRaw, expectedRaw] = stored.split('$');
  const iterations = Number(iterationsRaw);
  if (
    algorithm !== 'pbkdf2-sha256-peppered' ||
    !Number.isInteger(iterations) ||
    iterations < 1 ||
    !saltRaw ||
    !expectedRaw
  ) {
    return false;
  }
  const salt = base64ToBytes(saltRaw);
  const expected = base64ToBytes(expectedRaw);
  const key = await crypto.subtle.importKey(
    'raw',
    await passwordKeyMaterial(password, pepper),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const actual = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      key,
      expected.length * 8
    )
  );
  return constantTimeEqual(actual, expected);
}

async function hmac(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(value)
  );
  return bytesToBase64(new Uint8Array(signature));
}

function randomOtp(): string {
  const maximum = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  const values = new Uint32Array(1);
  do {
    crypto.getRandomValues(values);
  } while (values[0] >= maximum);
  return String(values[0] % 1_000_000).padStart(6, '0');
}

function expiryIso(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

function requireEmailConfiguration(env: EmailAuthEnv): void {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM || !env.OTP_SECRET) {
    throw new AuthError(503, 'Email sign-in is not configured');
  }
}

async function enforceSendLimits(
  env: EmailAuthEnv,
  email: string,
  requestIp: string
): Promise<string> {
  const now = Date.now();
  const hourAgo = new Date(now - 60 * 60_000).toISOString();
  await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    'DELETE FROM email_auth_challenges WHERE created_at <= ?',
    [new Date(now - 24 * 60 * 60_000).toISOString()]
  );
  const cooldown = new Date(now - EMAIL_SEND_COOLDOWN_SECONDS * 1000).toISOString();
  const ipHash = await hmac(env.OTP_SECRET, `ip:${requestIp || 'unknown'}`);

  const recent = await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    `SELECT
       SUM(CASE WHEN email = ? THEN 1 ELSE 0 END) AS email_count,
       SUM(CASE WHEN ip_hash = ? THEN 1 ELSE 0 END) AS ip_count,
       MAX(CASE WHEN email = ? THEN created_at ELSE NULL END) AS last_email_at
     FROM email_auth_challenges
     WHERE created_at > ?`,
    [email, ipHash, email, hourAgo]
  );
  const row = recent.rows[0];
  if (String(row?.last_email_at ?? '') > cooldown) {
    throw new AuthError(429, 'Please wait one minute before requesting another code');
  }
  if (Number(row?.email_count ?? 0) >= EMAIL_SEND_LIMIT_PER_HOUR) {
    throw new AuthError(429, 'Too many codes requested. Try again later');
  }
  if (Number(row?.ip_count ?? 0) >= IP_SEND_LIMIT_PER_HOUR) {
    throw new AuthError(429, 'Too many codes requested from this device. Try again later');
  }
  return ipHash;
}

async function sendOtpEmail(
  env: EmailAuthEnv,
  email: string,
  otp: string,
  purpose: ChallengePurpose,
  idempotencyKey: string
): Promise<void> {
  const action = purpose === 'register' ? 'verify your email' : 'sign in';
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [email],
      subject: `Your Travel Expenses sign-in code`,
      text: `Use code ${otp} to ${action}. It expires in ${OTP_LIFETIME_MINUTES} minutes. If you did not request this, you can ignore this email.`,
      html: `<p>Use this code to ${action}:</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${otp}</p><p>It expires in ${OTP_LIFETIME_MINUTES} minutes. If you did not request this, you can ignore this email.</p>`,
      tags: [{ name: 'purpose', value: purpose }],
    }),
  });
  if (!response.ok) {
    throw new AuthError(502, 'Could not send the verification email. Please try again');
  }
}

function isPlayReviewAccount(env: EmailAuthEnv, email: string): boolean {
  const demoEmail = env.PLAY_REVIEW_EMAIL?.trim().toLowerCase();
  const demoOtp = env.PLAY_REVIEW_OTP?.trim();
  return Boolean(demoEmail && demoOtp && email === demoEmail && /^\d{6}$/.test(demoOtp));
}

async function createChallenge(
  env: EmailAuthEnv,
  input: {
    email: string;
    purpose: ChallengePurpose;
    passwordHash?: string;
    name?: string;
    requestIp: string;
    skipEmail?: boolean;
    fixedOtp?: string;
  }
): Promise<{ challengeId: string; expiresAt: string }> {
  const ipHash = await enforceSendLimits(env, input.email, input.requestIp);
  const id = crypto.randomUUID();
  const otp = input.fixedOtp && /^\d{6}$/.test(input.fixedOtp) ? input.fixedOtp : randomOtp();
  const otpHash = await hmac(env.OTP_SECRET, `otp:${id}:${otp}`);
  const expiresAt = expiryIso(OTP_LIFETIME_MINUTES);
  const now = new Date().toISOString();

  await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    `INSERT INTO email_auth_challenges
      (id, email, purpose, otp_hash, password_hash, name, ip_hash, expires_at,
       attempts, consumed_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)`,
    [
      id,
      input.email,
      input.purpose,
      otpHash,
      input.passwordHash ?? null,
      input.name ?? null,
      ipHash,
      expiresAt,
      now,
    ]
  );

  if (!input.skipEmail) {
    try {
      await sendOtpEmail(env, input.email, otp, input.purpose, id);
    } catch (error) {
      await execute(
        env.TURSO_DATABASE_URL,
        env.TURSO_AUTH_TOKEN,
        'DELETE FROM email_auth_challenges WHERE id = ?',
        [id]
      ).catch(() => undefined);
      throw error;
    }
  }

  return { challengeId: id, expiresAt };
}

async function loadAndVerifyChallenge(
  env: EmailAuthEnv,
  challengeId: string,
  otp: string,
  purpose: ChallengePurpose
): Promise<Challenge> {
  if (!/^\d{6}$/.test(otp)) {
    throw new AuthError(400, 'Enter the six-digit code');
  }
  const result = await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    `SELECT id, email, purpose, otp_hash, password_hash, name, expires_at,
            attempts, consumed_at
     FROM email_auth_challenges WHERE id = ? LIMIT 1`,
    [challengeId]
  );
  const row = result.rows[0];
  if (!row || String(row.purpose) !== purpose) {
    throw new AuthError(400, 'Invalid or expired verification code');
  }
  const challenge: Challenge = {
    id: String(row.id),
    email: String(row.email),
    purpose: String(row.purpose) as ChallengePurpose,
    otpHash: String(row.otp_hash),
    passwordHash: row.password_hash == null ? null : String(row.password_hash),
    name: row.name == null ? null : String(row.name),
    expiresAt: String(row.expires_at),
    attempts: Number(row.attempts),
    consumedAt: row.consumed_at == null ? null : String(row.consumed_at),
  };
  if (
    challenge.consumedAt ||
    challenge.expiresAt <= new Date().toISOString() ||
    challenge.attempts >= OTP_MAX_ATTEMPTS
  ) {
    throw new AuthError(400, 'Invalid or expired verification code');
  }

  await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    'UPDATE email_auth_challenges SET attempts = attempts + 1 WHERE id = ?',
    [challenge.id]
  );
  const actualHash = await hmac(env.OTP_SECRET, `otp:${challenge.id}:${otp}`);
  if (!constantTimeEqual(base64ToBytes(actualHash), base64ToBytes(challenge.otpHash))) {
    throw new AuthError(400, 'Invalid or expired verification code');
  }
  const claimed = await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    `UPDATE email_auth_challenges
     SET consumed_at = ?, password_hash = NULL
     WHERE id = ? AND consumed_at IS NULL`,
    [new Date().toISOString(), challenge.id]
  );
  if (claimed.affectedRows !== 1) {
    throw new AuthError(400, 'Invalid or expired verification code');
  }
  return challenge;
}

function mapUser(row: Record<string, string | number | null>): AuthUser {
  return {
    id: String(row.id),
    googleSub: String(row.google_sub),
    email: row.email == null ? null : String(row.email),
    name: row.name == null ? null : String(row.name),
    homeCountry: row.home_country == null ? null : String(row.home_country),
    defaultCurrency: row.default_currency == null ? null : String(row.default_currency),
  };
}

async function findUserByEmail(
  env: EmailAuthEnv,
  email: string
): Promise<AuthUser | null> {
  const result = await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    `SELECT id, google_sub, email, name, home_country, default_currency
     FROM users WHERE lower(email) = ? LIMIT 1`,
    [email]
  );
  return result.rows[0] ? mapUser(result.rows[0]) : null;
}

async function ensureEmailCredential(
  env: EmailAuthEnv,
  userId: string,
  email: string
): Promise<void> {
  const existing = await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    'SELECT user_id FROM email_credentials WHERE email = ? LIMIT 1',
    [email]
  );
  if (existing.rows[0]) return;
  const now = new Date().toISOString();
  await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    `INSERT INTO email_credentials
      (user_id, email, password_hash, verified_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [userId, email, OTP_ONLY_PASSWORD_HASH, now, now, now]
  );
}

async function provisionEmailUser(env: EmailAuthEnv, email: string): Promise<AuthUser> {
  const existing = await findUserByEmail(env, email);
  if (existing) {
    await ensureEmailCredential(env, existing.id, email);
    return existing;
  }

  const now = new Date().toISOString();
  const userId = crypto.randomUUID();
  const localSubject = `email:${crypto.randomUUID()}`;
  const name = displayNameFromEmail(email);
  await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    `INSERT INTO users (id, google_sub, email, name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [userId, localSubject, email, name, now, now]
  );
  await ensureEmailCredential(env, userId, email);
  return {
    id: userId,
    googleSub: localSubject,
    email,
    name,
    homeCountry: null,
    defaultCurrency: null,
  };
}

export async function requestRegistrationOtp(
  env: EmailAuthEnv,
  input: { email: string; password: string; name: string; requestIp: string }
): Promise<{ challengeId: string; expiresAt: string }> {
  requireEmailConfiguration(env);
  const email = validateEmail(input.email);
  validatePassword(input.password);
  const name = input.name.trim();
  if (name.length < 2 || name.length > 100) {
    throw new AuthError(400, 'Enter your name');
  }
  const existingCredential = await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    'SELECT user_id FROM email_credentials WHERE email = ? LIMIT 1',
    [email]
  );
  if (existingCredential.rows[0]) {
    throw new AuthError(409, 'An account already exists. Sign in instead');
  }
  // Apply inexpensive abuse controls before performing the costly password hash.
  await enforceSendLimits(env, email, input.requestIp);
  return createChallenge(env, {
    email,
    purpose: 'register',
    passwordHash: await hashPassword(input.password, env.OTP_SECRET),
    name,
    requestIp: input.requestIp,
  });
}

export async function verifyRegistrationOtp(
  env: EmailAuthEnv,
  input: { challengeId: string; otp: string }
): Promise<AuthUser> {
  requireEmailConfiguration(env);
  const challenge = await loadAndVerifyChallenge(
    env,
    input.challengeId,
    input.otp,
    'register'
  );
  if (!challenge.passwordHash) {
    throw new AuthError(400, 'Registration has expired. Start again');
  }
  const duplicate = await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    'SELECT user_id FROM email_credentials WHERE email = ? LIMIT 1',
    [challenge.email]
  );
  if (duplicate.rows[0]) {
    throw new AuthError(409, 'An account already exists. Sign in instead');
  }

  const now = new Date().toISOString();
  let user = await findUserByEmail(env, challenge.email);
  if (!user) {
    const userId = crypto.randomUUID();
    const localSubject = `email:${crypto.randomUUID()}`;
    await execute(
      env.TURSO_DATABASE_URL,
      env.TURSO_AUTH_TOKEN,
      `INSERT INTO users (id, google_sub, email, name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [userId, localSubject, challenge.email, challenge.name, now, now]
    );
    user = {
      id: userId,
      googleSub: localSubject,
      email: challenge.email,
      name: challenge.name,
      homeCountry: null,
      defaultCurrency: null,
    };
  } else {
    await execute(
      env.TURSO_DATABASE_URL,
      env.TURSO_AUTH_TOKEN,
      `UPDATE users SET name = COALESCE(name, ?), email = ?, updated_at = ? WHERE id = ?`,
      [challenge.name, challenge.email, now, user.id]
    );
    user = { ...user, email: challenge.email, name: user.name ?? challenge.name };
  }

  await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    `INSERT INTO email_credentials
      (user_id, email, password_hash, verified_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [user.id, challenge.email, challenge.passwordHash, now, now, now]
  );
  return user;
}

export async function signInWithPassword(
  env: EmailAuthEnv,
  input: { email: string; password: string; requestIp: string }
): Promise<AuthUser> {
  if (!env.OTP_SECRET) {
    throw new AuthError(503, 'Email sign-in is not configured');
  }
  const email = validateEmail(input.email);
  if (!input.password) {
    throw new AuthError(401, 'Incorrect email or password');
  }
  const emailHash = await hmac(env.OTP_SECRET, `email:${email}`);
  const ipHash = await hmac(env.OTP_SECRET, `ip:${input.requestIp || 'unknown'}`);
  const attemptWindow = new Date(
    Date.now() - PASSWORD_ATTEMPT_WINDOW_MINUTES * 60_000
  ).toISOString();
  await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    'DELETE FROM password_login_attempts WHERE created_at <= ?',
    [attemptWindow]
  );
  const attempts = await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    `SELECT
       SUM(CASE WHEN email_hash = ? THEN 1 ELSE 0 END) AS email_count,
       SUM(CASE WHEN ip_hash = ? THEN 1 ELSE 0 END) AS ip_count
     FROM password_login_attempts
     WHERE created_at > ?`,
    [emailHash, ipHash, attemptWindow]
  );
  if (
    Number(attempts.rows[0]?.email_count ?? 0) >= PASSWORD_ATTEMPT_LIMIT ||
    Number(attempts.rows[0]?.ip_count ?? 0) >= PASSWORD_ATTEMPT_LIMIT
  ) {
    throw new AuthError(429, 'Too many sign-in attempts. Try again later');
  }
  const result = await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    `SELECT users.id, users.google_sub, users.email, users.name,
            users.home_country, users.default_currency,
            email_credentials.password_hash
     FROM email_credentials
     INNER JOIN users ON users.id = email_credentials.user_id
     WHERE email_credentials.email = ?
     LIMIT 1`,
    [email]
  );
  const row = result.rows[0];
  const storedHash = row ? String(row.password_hash) : DUMMY_PASSWORD_HASH;
  const passwordMatches =
    storedHash !== OTP_ONLY_PASSWORD_HASH &&
    (await verifyPassword(input.password, storedHash, env.OTP_SECRET));
  if (!row || !passwordMatches) {
    await execute(
      env.TURSO_DATABASE_URL,
      env.TURSO_AUTH_TOKEN,
      `INSERT INTO password_login_attempts (id, email_hash, ip_hash, created_at)
       VALUES (?, ?, ?, ?)`,
      [crypto.randomUUID(), emailHash, ipHash, new Date().toISOString()]
    );
    throw new AuthError(401, 'Incorrect email or password');
  }
  await execute(
    env.TURSO_DATABASE_URL,
    env.TURSO_AUTH_TOKEN,
    'DELETE FROM password_login_attempts WHERE email_hash = ?',
    [emailHash]
  );
  return mapUser(row);
}

export async function requestLoginOtp(
  env: EmailAuthEnv,
  input: { email: string; requestIp: string }
): Promise<{ challengeId: string; expiresAt: string; message?: string }> {
  requireEmailConfiguration(env);
  const email = validateEmail(input.email);

  // Play reviewers: issue a challenge for the fixed OTP without email delivery.
  if (isPlayReviewAccount(env, email)) {
    return createChallenge(env, {
      email,
      purpose: 'login',
      requestIp: input.requestIp,
      skipEmail: true,
      fixedOtp: env.PLAY_REVIEW_OTP!.trim(),
    });
  }

  // Auto-create path: always email a real code for valid addresses (first login registers).
  return createChallenge(env, {
    email,
    purpose: 'login',
    requestIp: input.requestIp,
  });
}

export async function verifyLoginOtp(
  env: EmailAuthEnv,
  input: { challengeId: string; otp: string }
): Promise<AuthUser> {
  requireEmailConfiguration(env);
  const challenge = await loadAndVerifyChallenge(
    env,
    input.challengeId,
    input.otp,
    'login'
  );
  return provisionEmailUser(env, challenge.email);
}
