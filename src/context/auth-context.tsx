import * as Google from 'expo-auth-session/providers/google';
import { makeRedirectUri, type AuthSessionResult } from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Platform } from 'react-native';

import {
  clearAuthSession,
  loadAuthSession,
  saveAuthSession,
  subscribeAuthSession,
} from '@/auth/session';
import {
  ApiError,
  createApplicationSession,
  deleteCurrentUserAccount,
  fetchCurrentUser,
  requestEmailLoginOtp,
  requestEmailRegistration,
  revokeApplicationSession,
  signInWithEmailPassword,
  updateCurrentUser,
  verifyEmailLoginOtp,
  verifyEmailRegistration,
  type EmailOtpChallenge,
  type UserProfile,
} from '@/services/api';
import type { AuthSession } from '@/types/expense';

WebBrowser.maybeCompleteAuthSession();

const OAUTH_DIAG = '[TTR OAuth diag]';
const SENSITIVE_OAUTH_KEYS = new Set([
  'code',
  'id_token',
  'access_token',
  'refresh_token',
  'client_id',
  'client_secret',
]);

function redactOAuthQuery(raw: string): string {
  return raw
    .split('&')
    .map((part) => {
      const eq = part.indexOf('=');
      const key = (eq === -1 ? part : part.slice(0, eq)).toLowerCase();
      if (SENSITIVE_OAUTH_KEYS.has(key)) {
        return `${eq === -1 ? part : part.slice(0, eq)}=[REDACTED]`;
      }
      return part;
    })
    .join('&');
}

/** Temporary: keep scheme/path, strip codes, tokens, and client IDs. */
function redactOAuthUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const hashIndex = url.indexOf('#');
  const withoutHash = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const hash = hashIndex === -1 ? '' : url.slice(hashIndex + 1);
  const queryIndex = withoutHash.indexOf('?');
  const base = queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex);
  const query = queryIndex === -1 ? '' : withoutHash.slice(queryIndex + 1);
  let redacted = base;
  if (query) redacted += `?${redactOAuthQuery(query)}`;
  if (hash) redacted += `#${hash.includes('=') ? redactOAuthQuery(hash) : '[REDACTED]'}`;
  return redacted;
}

function oauthResultSnapshot(result: AuthSessionResult) {
  const params = 'params' in result ? result.params : undefined;
  return {
    type: result.type,
    url: 'url' in result ? redactOAuthUrl(result.url) : null,
    paramKeys: params ? Object.keys(params) : [],
    hasCode: Boolean(params?.code),
    hasIdToken: Boolean(params?.id_token),
    hasAccessToken: Boolean(params?.access_token),
    error: 'error' in result ? result.error?.message ?? result.errorCode ?? null : null,
  };
}

function logOAuthDiag(message: string, details?: Record<string, unknown>): void {
  if (details) {
    console.warn(OAUTH_DIAG, message, details);
    return;
  }
  console.warn(OAUTH_DIAG, message);
}

function redirectUriShape(uri: string | null | undefined) {
  if (!uri) {
    return {
      uri: null,
      scheme: null,
      hasOauthredirectPath: false,
      isPackageScheme: false,
      isGoogleReversedScheme: false,
      isHttps: false,
    };
  }
  const isGoogleReversedScheme = uri.startsWith('com.googleusercontent.apps.');
  return {
    uri: isGoogleReversedScheme
      ? uri.replace(/^com\.googleusercontent\.apps\.[^:/]+/, 'com.googleusercontent.apps.[REDACTED]')
      : uri,
    scheme: isGoogleReversedScheme
      ? 'com.googleusercontent.apps.[REDACTED]'
      : (uri.split(':')[0] ?? null),
    hasOauthredirectPath: /oauthredirect/i.test(uri),
    isPackageScheme: uri.startsWith('com.arkconsultinggroup.travelexpenses:'),
    isGoogleReversedScheme,
    isHttps: uri.startsWith('https:'),
  };
}

function authorizeRedirectUri(requestUrl: string | undefined): string | null {
  if (!requestUrl) return null;
  const match = requestUrl.match(/[?&]redirect_uri=([^&]+)/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1].replace(/\+/g, ' '));
  } catch {
    return match[1];
  }
}

function agentLog(
  location: string,
  message: string,
  data: Record<string, unknown>,
  hypothesisId: string
): void {
  logOAuthDiag(message, {
    location,
    hypothesisId,
    ...data,
  });
}

type AuthContextValue = {
  session: AuthSession | null;
  ready: boolean;
  signingIn: boolean;
  error: string | null;
  signIn: () => Promise<void>;
  registerWithEmail: (input: {
    name: string;
    email: string;
    password: string;
  }) => Promise<EmailOtpChallenge | null>;
  verifyEmailRegistration: (challengeId: string, otp: string) => Promise<boolean>;
  signInWithEmailPassword: (email: string, password: string) => Promise<boolean>;
  requestEmailLoginOtp: (email: string) => Promise<EmailOtpChallenge | null>;
  verifyEmailLoginOtp: (challengeId: string, otp: string) => Promise<boolean>;
  updateProfile: (input: {
    name?: string;
    homeCountry?: string | null;
    defaultCurrency?: string | null;
  }) => Promise<UserProfile | null>;
  deleteAccount: () => Promise<boolean>;
  signOut: () => Promise<void>;
  configured: boolean;
  /** Exact URI to add under Google Cloud → Web client → Authorized redirect URIs */
  redirectUri: string;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function googleClientIds() {
  return {
    iosClientId: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
    androidClientId: process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID,
    webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
    clientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
  };
}

function clearWebAuthCallbackUrl(): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  const hash = window.location.hash;
  if (
    !hash ||
    (!hash.includes('id_token=') && !hash.includes('code=') && !hash.includes('error='))
  ) {
    return;
  }
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${window.location.search}`
  );
}

async function establishSession(idToken: string): Promise<AuthSession> {
  const session = await createApplicationSession(idToken);
  if (!session.user.id) {
    throw new ApiError(503, 'API did not return a user. Redeploy the Worker authenticated API.');
  }
  return session;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [ready, setReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finishingRef = useRef(false);
  const handledResponseRef = useRef<AuthSessionResult | null>(null);

  const ids = useMemo(() => googleClientIds(), []);
  const configured =
    Platform.OS === 'web'
      ? Boolean(ids.webClientId)
      : Boolean(
          ids.webClientId &&
            (Platform.OS === 'android' ? ids.androidClientId : ids.iosClientId)
        );

  // Web uses AuthSession. Native uses Google's Credential Manager / native SDK,
  // which does not use a browser redirect URI on Android.
  const webRedirectUri =
    Platform.OS === 'web' ? makeRedirectUri({ preferLocalhost: true }) : undefined;

  const [request, response, promptAsync] = Google.useIdTokenAuthRequest(
    configured
      ? {
          iosClientId: ids.iosClientId,
          androidClientId: ids.androidClientId,
          webClientId: ids.webClientId,
          clientId: ids.clientId,
          ...(webRedirectUri ? { redirectUri: webRedirectUri } : {}),
        }
      : {
          clientId: 'UNCONFIGURED.apps.googleusercontent.com',
          webClientId: 'UNCONFIGURED.apps.googleusercontent.com',
          ...(webRedirectUri ? { redirectUri: webRedirectUri } : {}),
        }
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const existing = await loadAuthSession();
      if (!cancelled) {
        setSession(existing);
        setReady(true);
      }
      if (existing) {
        try {
          const profile = await fetchCurrentUser();
          const latest = await loadAuthSession();
          if (!cancelled && latest) {
            await saveAuthSession({ ...latest, user: { ...latest.user, ...profile } });
          }
        } catch {
          // Keep the cached session if the profile refresh fails.
        }
      }
    })();
    const unsubscribe = subscribeAuthSession((next) => {
      if (!cancelled) setSession(next);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!request) return;
    // #region agent log
    agentLog(
      'auth-context.tsx:AuthRequest',
      'AuthRequest ready',
      {
        platform: Platform.OS,
        responseType: request.responseType,
        redirect: redirectUriShape(request.redirectUri),
        authorizeRedirect: redirectUriShape(authorizeRedirectUri(request.url ?? undefined)),
        hasAndroidClientId: Boolean(ids.androidClientId),
      },
      'H1'
    );
    // #endregion
  }, [ids.androidClientId, request]);

  const finishWithAuthResult = useCallback(
    async (result: AuthSessionResult) => {
      const snapshot = {
        ...oauthResultSnapshot(result),
        expectedRedirect: redirectUriShape(request?.redirectUri ?? null),
      };
      // #region agent log
      agentLog('auth-context.tsx:finishWithAuthResult', 'AuthSession result', snapshot, 'H5');
      // #endregion
      if (finishingRef.current) return;
      if (result.type !== 'success') {
        if (result.type === 'error') {
          setError(result.error?.message ?? 'Google sign-in failed');
        } else if (result.type === 'dismiss' || result.type === 'cancel') {
          if (Platform.OS !== 'web') {
            // Android Custom Tabs often dismiss after Google opens the app via Linking.
            return;
          }
          setError(
            'Sign-in did not finish. Open http://localhost:8081 in Chrome or Safari (Cursor’s browser often blocks Google after Allow), and add this Redirect URI in Google Cloud Console (Web client).'
          );
        }
        return;
      }

      clearWebAuthCallbackUrl();
      finishingRef.current = true;
      setSigningIn(true);
      setError(null);
      try {
        let idToken =
          result.params.id_token ||
          (result.authentication as { idToken?: string } | null)?.idToken ||
          '';

        if (!idToken) {
          // #region agent log
          agentLog(
            'auth-context.tsx:finishWithAuthResult',
            'No ID token after success response',
            { hasCode: Boolean(result.params.code) },
            'H3'
          );
          // #endregion
          setError(
            'Google did not return an ID token. Check OAuth client IDs and redirect URIs in Google Cloud Console.'
          );
          return;
        }

        const next = await establishSession(idToken);
        setSession(next);
        setError(null);
        // #region agent log
        agentLog(
          'auth-context.tsx:finishWithAuthResult',
          'Application session established',
          { hasUserId: Boolean(next.user.id) },
          'H3'
        );
        // #endregion
      } catch (e) {
        await clearAuthSession();
        setSession(null);
        // #region agent log
        agentLog(
          'auth-context.tsx:finishWithAuthResult',
          'Session establish failed',
          {
            isApiError: e instanceof ApiError,
            status: e instanceof ApiError ? e.status : null,
            name: e instanceof Error ? e.name : 'unknown',
          },
          'H3'
        );
        // #endregion
        if (e instanceof ApiError) {
          setError(e.message);
        } else {
          setError(e instanceof Error ? e.message : 'Google sign-in failed');
        }
      } finally {
        finishingRef.current = false;
        setSigningIn(false);
      }
    },
    [request]
  );

  // Completes sign-in when Google redirects back (popup or full-page return).
  useEffect(() => {
    if (!response || handledResponseRef.current === response) return;
    handledResponseRef.current = response;
    void finishWithAuthResult(response);
  }, [response, finishWithAuthResult]);

  const signIn = useCallback(async () => {
    if (!configured) {
      setError(
        'Add EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID (and iOS/Android IDs) to .env, then restart Expo.'
      );
      return;
    }
    setError(null);
    setSigningIn(true);
    if (Platform.OS !== 'web') {
      try {
        if (!ids.webClientId) {
          throw new Error('Missing Google Web client ID for native token verification.');
        }
        // #region agent log
        agentLog(
          'auth-context.tsx:signIn',
          'Native Google Sign-In starting',
          {
            platform: Platform.OS,
            hasWebClientId: true,
            hasPlatformClientId: Boolean(
              Platform.OS === 'android' ? ids.androidClientId : ids.iosClientId
            ),
          },
          'H12'
        );
        // #endregion
        const { nativeGoogleIdToken } = await import('@/services/native-google-sign-in');
        const idToken = await nativeGoogleIdToken(ids.webClientId, ids.iosClientId);
        if (!idToken) {
          setSigningIn(false);
          return;
        }
        const next = await establishSession(idToken);
        setSession(next);
        setError(null);
        // #region agent log
        agentLog(
          'auth-context.tsx:signIn',
          'Native application session established',
          { hasUserId: Boolean(next.user.id) },
          'H12'
        );
        // #endregion
      } catch (e) {
        await clearAuthSession();
        setSession(null);
        const { nativeGoogleErrorMessage } = await import('@/services/native-google-sign-in');
        setError(nativeGoogleErrorMessage(e));
        // #region agent log
        agentLog(
          'auth-context.tsx:signIn',
          'Native Google Sign-In failed',
          {
            isApiError: e instanceof ApiError,
            status: e instanceof ApiError ? e.status : null,
            name: e instanceof Error ? e.name : 'unknown',
          },
          'H12'
        );
        // #endregion
      } finally {
        setSigningIn(false);
      }
      return;
    }
    if (!request) {
      setError('Google sign-in is still preparing. Wait a second and try again.');
      setSigningIn(false);
      return;
    }
    try {
      // #region agent log
      agentLog(
        'auth-context.tsx:signIn',
        'promptAsync starting',
        {
          platform: Platform.OS,
          redirect: redirectUriShape(request.redirectUri),
        },
        'H4'
      );
      // #endregion
      const result = await promptAsync();
      // #region agent log
      agentLog(
        'auth-context.tsx:signIn',
        'promptAsync returned',
        oauthResultSnapshot(result),
        'H4'
      );
      // #endregion
      // On web, success often arrives via `response` effect; still handle here for native/popup.
      await finishWithAuthResult(result);
    } catch (e) {
      // #region agent log
      agentLog(
        'auth-context.tsx:signIn',
        'promptAsync threw',
        { name: e instanceof Error ? e.name : 'unknown' },
        'H4'
      );
      // #endregion
      setError(e instanceof Error ? e.message : 'Google sign-in failed');
      setSigningIn(false);
    }
  }, [configured, ids, promptAsync, request, finishWithAuthResult]);

  const emailError = useCallback((errorValue: unknown) => {
    setError(
      errorValue instanceof ApiError || errorValue instanceof Error
        ? errorValue.message
        : 'Email authentication failed'
    );
  }, []);

  const registerWithEmail = useCallback(
    async (input: { name: string; email: string; password: string }) => {
      setSigningIn(true);
      setError(null);
      try {
        return await requestEmailRegistration(input);
      } catch (errorValue) {
        emailError(errorValue);
        return null;
      } finally {
        setSigningIn(false);
      }
    },
    [emailError]
  );

  const finishEmailSession = useCallback(
    async (action: () => Promise<AuthSession>): Promise<boolean> => {
      setSigningIn(true);
      setError(null);
      try {
        const next = await action();
        setSession(next);
        return true;
      } catch (errorValue) {
        await clearAuthSession();
        setSession(null);
        emailError(errorValue);
        return false;
      } finally {
        setSigningIn(false);
      }
    },
    [emailError]
  );

  const verifyRegistration = useCallback(
    (challengeId: string, otp: string) =>
      finishEmailSession(() => verifyEmailRegistration(challengeId, otp)),
    [finishEmailSession]
  );

  const emailPasswordSignIn = useCallback(
    (email: string, password: string) =>
      finishEmailSession(() => signInWithEmailPassword(email, password)),
    [finishEmailSession]
  );

  const requestLoginOtp = useCallback(
    async (email: string) => {
      setSigningIn(true);
      setError(null);
      try {
        return await requestEmailLoginOtp(email);
      } catch (errorValue) {
        emailError(errorValue);
        return null;
      } finally {
        setSigningIn(false);
      }
    },
    [emailError]
  );

  const verifyLoginOtp = useCallback(
    (challengeId: string, otp: string) =>
      finishEmailSession(() => verifyEmailLoginOtp(challengeId, otp)),
    [finishEmailSession]
  );

  const updateProfile = useCallback(
    async (input: {
      name?: string;
      homeCountry?: string | null;
      defaultCurrency?: string | null;
    }) => {
      setSigningIn(true);
      setError(null);
      try {
        const profile = await updateCurrentUser(input);
        setSession((current) =>
          current ? { ...current, user: { ...current.user, ...profile } } : current
        );
        return profile;
      } catch (errorValue) {
        emailError(errorValue);
        return null;
      } finally {
        setSigningIn(false);
      }
    },
    [emailError]
  );

  const deleteAccount = useCallback(async () => {
    setSigningIn(true);
    setError(null);
    try {
      await deleteCurrentUserAccount();
      if (Platform.OS !== 'web') {
        const { nativeGoogleSignOut } = await import('@/services/native-google-sign-in');
        await nativeGoogleSignOut().catch(() => {});
      }
      clearWebAuthCallbackUrl();
      setSession(null);
      return true;
    } catch (errorValue) {
      emailError(errorValue);
      return false;
    } finally {
      setSigningIn(false);
    }
  }, [emailError]);

  const signOut = useCallback(async () => {
    const current = await loadAuthSession();
    if (current?.refreshToken) {
      await revokeApplicationSession(current.refreshToken);
    }
    if (Platform.OS !== 'web') {
      const { nativeGoogleSignOut } = await import('@/services/native-google-sign-in');
      await nativeGoogleSignOut().catch(() => {});
    }
    await clearAuthSession();
    clearWebAuthCallbackUrl();
    setSession(null);
    setError(null);
    setSigningIn(false);
  }, []);

  const value = useMemo(
    () => ({
      session,
      ready,
      signingIn,
      error,
      signIn,
      registerWithEmail,
      verifyEmailRegistration: verifyRegistration,
      signInWithEmailPassword: emailPasswordSignIn,
      requestEmailLoginOtp: requestLoginOtp,
      verifyEmailLoginOtp: verifyLoginOtp,
      updateProfile,
      deleteAccount,
      signOut,
      configured,
      redirectUri: webRedirectUri ?? '',
    }),
    [
      session,
      ready,
      signingIn,
      error,
      signIn,
      registerWithEmail,
      verifyRegistration,
      emailPasswordSignIn,
      requestLoginOtp,
      verifyLoginOtp,
      updateProfile,
      deleteAccount,
      signOut,
      configured,
      webRedirectUri,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
