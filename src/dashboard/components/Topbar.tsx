import { useEffect, useMemo, useState, type RefObject } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Icon from '../../components/Icon';
import { useAuth } from '../auth/AuthProvider';
import { supabase } from '../../lib/supabaseClient';
import type { DashboardRole } from '../types';
import {
  fetchMyNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type InAppNotification,
} from '../services/notificationsService';
import { searchDashboard, type GlobalSearchResult } from '../services/globalSearchService';
import TopbarAccountMenu from './TopbarAccountMenu';
import { locate, visibleAreas } from '../navigation/navigation';
import { DashboardLanguageSelect, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';

type TopbarProps = {
  role: DashboardRole;
  onOpenSidebar: () => void;
  menuButtonRef?: RefObject<HTMLButtonElement | null>;
  menuOpen?: boolean;
};

export default function Topbar({ role, onOpenSidebar, menuButtonRef, menuOpen = false }: TopbarProps) {
  const { t } = useDashboardLanguage();
  const navigate = useNavigate();
  const { isConfigured, profile, role: authRole, signOut } = useAuth();
  const { pathname } = useLocation();
  // The top bar names the current area (e.g. "Sessions"), so pages need no repeated eyebrow.
  const currentArea = locate(visibleAreas(role, authRole), pathname)?.area.label ?? 'Dashboard';
  const [notifications, setNotifications] = useState<InAppNotification[]>([]);
  const [search, setSearch] = useState('');
  const [searchResults, setSearchResults] = useState<GlobalSearchResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');

  useEffect(() => {
    if (!isConfigured || !profile) {
      setNotifications([]);
      return;
    }

    fetchMyNotifications()
      .then(setNotifications)
      .catch((error) => {
        if (import.meta.env.DEV) {
          console.error('Notifications fetch failed:', error);
        }
        setNotifications([]);
      });

    const channel = supabase
      ?.channel(`in-app-notifications:${profile.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'in_app_notifications',
          filter: `recipient_id=eq.${profile.id}`,
        },
        () => {
          fetchMyNotifications()
            .then(setNotifications)
            .catch((error) => {
              if (import.meta.env.DEV) {
                console.error('Notifications realtime refresh failed:', error);
              }
            });
        },
      )
      .subscribe();

    return () => {
      if (channel) {
        supabase?.removeChannel(channel);
      }
    };
  }, [isConfigured, profile]);

  const unreadCount = useMemo(
    () => notifications.filter((notification) => !notification.read_at).length,
    [notifications],
  );

  useEffect(() => {
    const query = search.trim();
    if (!query || query.length < 2 || !isConfigured) {
      setSearchResults([]);
      setSearchLoading(false);
      setSearchError('');
      return undefined;
    }

    let cancelled = false;
    setSearchLoading(true);
    const timeout = window.setTimeout(() => {
      searchDashboard(role, query)
        .then((results) => {
          if (!cancelled) {
            setSearchResults(results);
            setSearchError('');
          }
        })
        .catch((error) => {
          if (!cancelled) {
            setSearchResults([]);
            setSearchError(error instanceof Error ? error.message : t('No matching records'));
          }
        })
        .finally(() => {
          if (!cancelled) {
            setSearchLoading(false);
          }
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [isConfigured, role, search, t]);

  async function handleSignOut() {
    await signOut();
    navigate('/dashboard/login', { replace: true });
  }

  async function handleMarkNotificationRead(notificationId: string) {
    try {
      await markNotificationRead(notificationId);
      setNotifications((current) =>
        current.map((item) =>
          item.id === notificationId ? { ...item, read_at: item.read_at || new Date().toISOString() } : item,
        ),
      );
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error('Notification read update failed:', error);
      }
    }
  }

  async function handleMarkAllNotificationsRead(notificationIds: string[]) {
    try {
      await markAllNotificationsRead(notificationIds);
      setNotifications((current) =>
        current.map((notification) =>
          notificationIds.includes(notification.id)
            ? { ...notification, read_at: notification.read_at || new Date().toISOString() }
            : notification,
        ),
      );
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error('Notifications bulk read update failed:', error);
      }
    }
  }

  return (
    <header className="dashboard-topbar">
      <button
        ref={menuButtonRef}
        className="dashboard-menu-toggle"
        type="button"
        aria-label={t('Open dashboard menu')}
        aria-controls="dashboard-sidebar"
        aria-expanded={menuOpen}
        onClick={onOpenSidebar}
      >
        <Icon name="menu" />
      </button>
      <div className="dashboard-topbar__title">
        <span>{t('Musliman Academy')}</span>
        <strong>{t(currentArea)}</strong>
      </div>
      <div className="dashboard-topbar-search">
        <Icon name="search" size={17} />
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t('Search dashboard')}
          aria-label={t('Search dashboard')}
        />
        {search.trim().length >= 2 && (
          <div className="dashboard-topbar-search__results">
            {searchLoading && <span>{t('Searching...')}</span>}
            {!searchLoading && searchError && <span>{searchError}</span>}
            {!searchLoading && !searchError && searchResults.length === 0 && <span>{t('No matching records')}</span>}
            {!searchLoading &&
              !searchError &&
              searchResults.map((result) => (
                <button
                  key={`${result.type}-${result.id}`}
                  type="button"
                  onClick={() => {
                    navigate(result.path);
                    setSearch('');
                    setSearchResults([]);
                  }}
                >
                  <strong>{result.label}</strong>
                  <small>{result.description}</small>
                </button>
              ))}
          </div>
        )}
      </div>
      <div className="dashboard-topbar__actions">
        <DashboardLanguageSelect className="dashboard-language-select--topbar" />
        <TopbarAccountMenu
          userName={profile?.full_name || t('Academy User')}
          userRole={authRole || role}
          userAvatarUrl={profile?.avatar_url}
          unreadNotificationsCount={unreadCount}
          notifications={notifications}
          onMarkNotificationRead={handleMarkNotificationRead}
          onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
          onSignOut={handleSignOut}
        />
      </div>
    </header>
  );
}
