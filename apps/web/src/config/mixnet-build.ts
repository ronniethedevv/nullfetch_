/**
 * Lets the page build a second tunnel, which Nym's package does not.
 *
 * `@nymproject/mix-tunnel` 0.3.7 keeps one worker for the life of the page, and its tunnel can be set up once. 2
 * of the 24 exit gateways we got while measuring accepted a connection and then sent nothing back, and with one worker
 * the only way to a different exit is a reload, which loses the session string the person has pasted in.
 *
 * So the build adds one export to the package: it stops the worker and forgets it, and the next setup starts a fresh
 * one. Nothing in between can send, because there is no worker to send through. The text it changes is matched exactly
 * and the package's version is pinned, so an update that moves it fails the build rather than shipping without it.
 */
const EDITS: ReadonlyArray<readonly [from: string, to: string]> = [
  ["let tunnelPromise;", "let tunnelPromise;\nlet liveWorker;"],
  ["const worker = new WorkerFactory();", "const worker = new WorkerFactory();\n    liveWorker = worker;"],
];

const RESTART = `
export const restartMixTunnel = () => {
    liveWorker?.terminate();
    liveWorker = undefined;
    tunnelPromise = undefined;
};
`;

export function isMixTunnelModule(id: string): boolean {
  return /@nymproject\/mix-tunnel\/dist\/esm\/index\.js(\?|$)/.test(id.replaceAll("\\", "/"));
}

export function makeRestartable(code: string): string {
  let result = code;
  for (const [from, to] of EDITS) {
    if (result.split(from).length !== 2) {
      throw new Error(`@nymproject/mix-tunnel has changed: "${from}" is not in it exactly once.`);
    }
    result = result.replace(from, () => to);
  }
  return result + RESTART;
}
