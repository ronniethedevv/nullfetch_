import { App } from "./App.tsx";
import { Providers } from "./providers.tsx";
import type { Route } from "./lib/route.ts";

/**
 * Everything that needs a wallet, behind the one dynamic import in `Root.tsx`.
 *
 * The default export is what `lazy` asks for. Import this file statically from anywhere and the
 * landing page starts shipping the wallet and the FHE SDK again.
 */
export default function AppShell({ route }: { route: Route }): React.ReactElement {
  return (
    <Providers>
      <App route={route} />
    </Providers>
  );
}
