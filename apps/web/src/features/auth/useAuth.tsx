import * as React from 'react';
import type { Role } from '@clinicq/shared';
import {
  apiFetch,
  onAuthInvalidated,
  refreshSession,
  setAccessToken,
  type AuthUserDto,
} from '@/lib/api';

interface AuthContextValue {
  user: AuthUserDto | null;
  isBootstrapping: boolean;
  setAuthenticatedSession: (accessToken: string, user: AuthUserDto) => void;
  logout: () => Promise<void>;
  deleteMyData: () => Promise<void>;
}

const AuthContext = React.createContext<AuthContextValue | null>(null);

export function homeRouteForRole(role: Role): string {
  if (role === 'patient') return '/book';
  if (role === 'system_admin') return '/system-admin';
  return '/staff/queue';
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = React.useState<AuthUserDto | null>(null);
  const [isBootstrapping, setIsBootstrapping] = React.useState(true);

  React.useEffect(() => {
    let active = true;
    onAuthInvalidated(() => {
      setAccessToken(null);
      setUser(null);
    });

    refreshSession()
      .then((res) => {
        if (!active) return;
        if (res) {
          setUser(res.user);
        } else {
          setUser(null);
        }
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setIsBootstrapping(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const setAuthenticatedSession = React.useCallback((token: string, nextUser: AuthUserDto) => {
    setAccessToken(token);
    setUser(nextUser);
  }, []);

  const logout = React.useCallback(async () => {
    try {
      await apiFetch('/auth/logout', { method: 'POST', skipAuthRefresh: true });
    } catch {
      // ignore logout network errors
    } finally {
      setAccessToken(null);
      setUser(null);
    }
  }, []);

  const deleteMyData = React.useCallback(async () => {
    await apiFetch('/auth/me', { method: 'DELETE' });
    setAccessToken(null);
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        isBootstrapping,
        setAuthenticatedSession,
        logout,
        deleteMyData,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = React.useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
