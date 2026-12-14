/// <reference types="vite/client" />
interface Window {
  machAssets: Record<string, string>;
}
interface ImportMetaEnv {
  /** ws(s):// or http(s):// origin of the game server. Defaults to the page origin in production. */
  readonly VITE_SERVER_URL?: string;
}
