import { mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writePrivateFileAtomicSync } from "./atomic-file.ts";
import { isRecord } from "./is-record.ts";

// Pi Web's own settings file in the pi agent directory: the sign-in password
// and the launcher's bind hostname. pi never reads it; pi's settings.json
// cannot carry these, since project commands would inherit a password placed
// in the environment (ADR 0001) and pi rewrites its own file.

export const WEB_CONFIG_FILENAME = "pi-web.json";
export const LOOPBACK_HOSTNAME = "127.0.0.1";
export const LAN_HOSTNAME = "0.0.0.0";

const MAX_PASSWORD_LENGTH = 512;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export interface RelayConfig {
  enabled: boolean;
  /** Relay server origin (`http://` or `https://`), no trailing slash. */
  url: string;
  /** Shared secret the relay server checks on its control connection. */
  token: string;
}

export interface WebConfig {
  /** Sign-in password, used unless `PI_WEB_PASSWORD` is set. */
  password?: string;
  /** Bind hostname the `pi-web` launcher uses unless `--hostname` or `PI_WEB_HOSTNAME` is set. */
  hostname?: string;
  /** Outbound cross-network relay: pi-web connects to a self-hosted `pi-web-relay` server. */
  relay?: RelayConfig;
}

export type PasswordSource = "env" | "settings" | null;
export type HostnameSource = "env" | "settings" | "default";

const CACHE_KEY = Symbol.for("pi-web:web-config-cache");
type ConfigCache = { path: string; mtimeMs: number; size: number; config: WebConfig };

function cache(): ConfigCache | null {
  return (globalThis as Record<PropertyKey, unknown>)[CACHE_KEY] as ConfigCache | null ?? null;
}

function setCache(entry: ConfigCache): void {
  (globalThis as Record<PropertyKey, unknown>)[CACHE_KEY] = entry;
}

/** Expand a leading `~` as pi's `expandTildePath()` does for `PI_CODING_AGENT_DIR`. */
function expandTilde(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}

/**
 * The pi agent directory, mirroring pi's `getAgentDir()`: `PI_CODING_AGENT_DIR`
 * when set, else `~/.pi/agent`. Kept free of the pi SDK import, since `proxy.ts`
 * resolves the password on every request and the SDK is a slow module load.
 */
export function webConfigAgentDir(env = process.env): string {
  const envDir = env.PI_CODING_AGENT_DIR?.trim();
  return envDir ? expandTilde(envDir) : join(homedir(), ".pi", "agent");
}

export function getWebConfigPath(agentDir = webConfigAgentDir()): string {
  return join(agentDir, WEB_CONFIG_FILENAME);
}

/** A relay server origin the settings may store, or undefined when unusable. */
export function parseRelayServerUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return undefined;
  if (parsed.pathname !== "/" && parsed.pathname !== "") return undefined;
  if (!parsed.hostname) return undefined;
  return parsed.origin;
}

/** A relay shared secret the settings may store, or undefined when unusable. */
export function parseRelayToken(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512 || /\s/.test(trimmed) || CONTROL_CHARACTERS.test(trimmed)) return undefined;
  return trimmed;
}

/** Hostname a saved relay URL is reached at, added to the Host allow-list while relay is on. */
export function relayHostname(url: string): string | undefined {
  const normalized = parseRelayServerUrl(url);
  if (!normalized) return undefined;
  return new URL(normalized).hostname.toLowerCase();
}

function parseWebConfig(path: string, text: string): WebConfig {
  const withoutBom = text.replace(/^\uFEFF/, "");
  if (!withoutBom.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutBom);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new SyntaxError(`${path}: ${reason}`);
  }
  if (!isRecord(parsed)) throw new Error(`Invalid ${WEB_CONFIG_FILENAME}: expected an object`);
  const config: WebConfig = {};
  if (parsed.password !== undefined) {
    if (typeof parsed.password !== "string") {
      throw new Error(`Invalid ${WEB_CONFIG_FILENAME}: password must be a string`);
    }
    if (parsed.password.length > 0) config.password = parsed.password;
  }
  if (parsed.hostname !== undefined) {
    if (typeof parsed.hostname !== "string" || !parsed.hostname.trim() || /\s/.test(parsed.hostname)) {
      throw new Error(`Invalid ${WEB_CONFIG_FILENAME}: hostname must be a host name without spaces`);
    }
    config.hostname = parsed.hostname.trim();
  }
  if (parsed.relay !== undefined) {
    if (!isRecord(parsed.relay)) {
      throw new Error(`Invalid ${WEB_CONFIG_FILENAME}: relay must be an object`);
    }
    const relay = parsed.relay;
    if (typeof relay.enabled !== "boolean") {
      throw new Error(`Invalid ${WEB_CONFIG_FILENAME}: relay.enabled must be a boolean`);
    }
    const url = parseRelayServerUrl(relay.url);
    if (!url) {
      throw new Error(`Invalid ${WEB_CONFIG_FILENAME}: relay.url must be an http(s) origin`);
    }
    const token = parseRelayToken(relay.token);
    if (!token) {
      throw new Error(`Invalid ${WEB_CONFIG_FILENAME}: relay.token must be a non-empty secret without spaces`);
    }
    config.relay = { enabled: relay.enabled, url, token };
  }
  return config;
}

/**
 * Read the saved web settings; a missing file reads as `{}`. A file that does
 * not parse throws, so a damaged file never silently turns the password off:
 * `proxy.ts` fails closed (500) instead of opening the UI.
 */
export function readWebConfig(agentDir = webConfigAgentDir()): WebConfig {
  const path = getWebConfigPath(agentDir);
  let stats;
  try {
    stats = statSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const cached = cache();
  if (cached && cached.path === path && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    return { ...cached.config };
  }
  const config = parseWebConfig(path, readFileSync(path, "utf8"));
  setCache({ path, mtimeMs: stats.mtimeMs, size: stats.size, config });
  return { ...config };
}

/** Replace the saved settings with `config`, keeping the file private (0600) and its keys only when set. */
export function writeWebConfig(config: WebConfig, agentDir = webConfigAgentDir()): void {
  const clean: WebConfig = {};
  if (config.password) clean.password = config.password;
  if (config.hostname) clean.hostname = config.hostname;
  if (config.relay) clean.relay = { enabled: config.relay.enabled, url: config.relay.url, token: config.relay.token };
  mkdirSync(agentDir, { recursive: true });
  writePrivateFileAtomicSync(getWebConfigPath(agentDir), `${JSON.stringify(clean, null, 2)}\n`);
}

function passwordFromEnvironment(env = process.env): string | undefined {
  const password = env.PI_WEB_PASSWORD;
  return typeof password === "string" && password.length > 0 ? password : undefined;
}

/** The sign-in password in force: `PI_WEB_PASSWORD` wins over the saved one. */
export function resolveWebPassword(agentDir = webConfigAgentDir(), env = process.env): string | undefined {
  return passwordFromEnvironment(env) ?? readWebConfig(agentDir).password;
}

/** Who decides the sign-in password: the environment, the saved settings, or no one. */
export function webPasswordSource(agentDir = webConfigAgentDir(), env = process.env): PasswordSource {
  if (passwordFromEnvironment(env)) return "env";
  return readWebConfig(agentDir).password ? "settings" : null;
}

/** A password the settings may store, or undefined when the value is unusable (empty, too long, control characters). */
export function parseWebPassword(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (!value.trim() || value.length > MAX_PASSWORD_LENGTH || CONTROL_CHARACTERS.test(value)) return undefined;
  return value;
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
  return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1";
}

function hostnameFromEnvironment(env = process.env): string | undefined {
  const hostname = env.PI_WEB_HOSTNAME?.trim();
  return hostname ? hostname : undefined;
}

function launcherHostnameSource(env = process.env): HostnameSource | undefined {
  const source = env.PI_WEB_HOSTNAME_SOURCE;
  return source === "env" || source === "settings" || source === "default" ? source : undefined;
}

/**
 * The bind hostname: the operator's `-H`/`PI_WEB_HOSTNAME` (the launcher marks
 * those `env`), else the saved setting, else loopback. Reading the saved value
 * rather than the launcher's resolved copy keeps Settings showing what the next
 * start will bind. Started without the launcher, `PI_WEB_HOSTNAME` itself is
 * the operator's choice.
 */
export function resolveWebHostname(agentDir = webConfigAgentDir(), env = process.env): { hostname: string; source: HostnameSource } {
  const fromEnv = hostnameFromEnvironment(env);
  const launcherSource = launcherHostnameSource(env);
  if (launcherSource === "env") return { hostname: fromEnv ?? LOOPBACK_HOSTNAME, source: "env" };
  if (!launcherSource && fromEnv) return { hostname: fromEnv, source: "env" };
  const saved = readWebConfig(agentDir).hostname;
  if (saved) return { hostname: saved, source: "settings" };
  if (launcherSource === "default") return { hostname: fromEnv ?? LOOPBACK_HOSTNAME, source: "default" };
  return { hostname: LOOPBACK_HOSTNAME, source: "default" };
}

/** Whether other devices can reach a server bound to `hostname`. */
export function isNetworkReachableHostname(hostname: string): boolean {
  return !isLoopbackHostname(hostname);
}
