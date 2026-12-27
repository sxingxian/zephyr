import { APP_API } from '@zephyr/shared/client';
import { Button, Card, CardHead, Chip, Note, useToast } from '@zephyr/ui';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiFailure, api, errorMessage } from '../lib/api';
import { nikoAsked, nikoHere } from '../lib/superiorNiko';

/** Settings › Account & security: a code to link Superior Niko, or end the link. Only for a member who came from there, or is linked. */
export function SuperiorNikoCard() {
  const toast = useToast();
  const nav = useNavigate();
  const [linked, setLinked] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    () =>
      api<{ linked: boolean }>(APP_API.myNiko)
        .then((r) => setLinked(r.linked))
        .catch(() => undefined), // not known: the card still shows to someone who came to link
    [],
  );
  useEffect(() => {
    void load();
    if (!code) return;
    // The code is typed in over there: this card says so when they come back to it.
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load, code]);
  const show = useCallback((el: HTMLDivElement | null) => {
    if (nikoHere()) el?.scrollIntoView({ block: 'center' });
  }, []);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      if (e instanceof ApiFailure && e.code === 'reauth_required') {
        toast.show('For your security, sign in again before making a code.', 'bad');
        nav(`/sign-in?reauth=1&next=${encodeURIComponent('/settings/security#superior-niko')}`);
      } else toast.show(errorMessage(e), 'bad');
    } finally {
      setBusy(false);
    }
  };
  const make = () =>
    run(async () => setCode((await api<{ code: string }>(APP_API.myNiko, { method: 'POST' })).code));
  const end = () =>
    run(async () => {
      await api(APP_API.myNiko, { method: 'DELETE' });
      setLinked(false);
      setCode(null);
      toast.show('Superior Niko is unlinked', 'good');
    });

  if (!linked && !nikoAsked()) return null;
  return (
    <div ref={show}>
      <Card>
        <CardHead title="Superior Niko">
          <Chip tone={linked ? 'good' : 'neutral'}>{linked ? 'Linked' : 'Not linked'}</Chip>
        </CardHead>
        <p className="z-hint">
          Superior Niko can tell you about your albums and the ones shared with you, your share links and what
          guests picked, the people you named, and how full your library is. It asks you before its AI may
          read guests’ or people’s names. It never sees a photo, a face, a link or a passcode, and it can’t
          change anything.
        </p>
        {code && (
          <Note tone="neutral" icon="link" role="status">
            <strong className="mono niko-code">
              {code.slice(0, 4)}-{code.slice(4)}
            </strong>
            <br />
            Type this code into Superior Niko, on Zephyr’s page. It works once, for ten minutes. Only type it
            into your own Superior Niko. We also emailed you that it was made.
          </Note>
        )}
        <div className="niko-acts">
          <Button kind={linked || code ? 'ghost' : 'primary'} size="sm" busy={busy} onClick={make}>
            {code ? 'Make another code' : 'Make a code'}
          </Button>
          {linked && (
            <Button kind="ghost" size="sm" disabled={busy} onClick={end}>
              End the link
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}
