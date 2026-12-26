import type { Client } from '../platform/client';
import { useUntilExited } from '../shell/exit';
import { ConsentDialog } from './ConsentDialog';
import { useConsentPrompt, usePreferences } from './data';
import { needsConsent } from './logic';

/**
 * Asks about consent once after sign-in when no choice is recorded or it was made under older terms. It is quiet
 * when the answer cannot be loaded, and closing it records nothing: the app keeps working, and Settings › Privacy
 * says the choice is still open. It asks again on the next launch.
 */
export function ConsentGate({ client }: { client: Client }) {
  const prefs = usePreferences(client);
  const handled = useConsentPrompt((state) => state.handled);
  const setHandled = useConsentPrompt((state) => state.setHandled);
  const wanted = Boolean(prefs.data && needsConsent(prefs.data) && !handled);

  // Astryx keeps a closed dialog's content in the page, so the dialog is mounted only while it is open and leaving.
  const mounted = useUntilExited(wanted);

  if (!mounted || !prefs.data) return null;
  return <ConsentDialog client={client} prefs={prefs.data} isOpen={wanted} onClose={setHandled} />;
}
