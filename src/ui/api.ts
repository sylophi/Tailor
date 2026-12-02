import { createContext, useContext, useState } from "react";
import type { State } from "../server";

// The token Tailor put in this page's URL, which every API call carries (server.ts).
const token = new URLSearchParams(location.search).get("token") ?? "";

// For what the page loads without fetch, like images.
export const withToken = (path: string) => `${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;

export async function call<T = State>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const res = await fetch(path, { method, headers: { "x-tailor-token": token }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

// Tailor.app's window adds what a page can't do itself (mac/Tailor.swift).
const native = (window as { webkit?: { messageHandlers?: { tailor?: { postMessage(message: object): Promise<unknown> } } } }).webkit?.messageHandlers?.tailor;
export const inApp = native !== undefined;

export const chooseApp = () => native!.postMessage({ type: "chooseApp" }) as Promise<string | null>;
export const choosePatch = () => native!.postMessage({ type: "choosePatch" }) as Promise<string | null>;
export const savePatch = (name: string) => native!.postMessage({ type: "savePatch", name }) as Promise<string | null>;
// Patches opened in Tailor from Finder, since the page last asked.
export const openedPatches = () => native!.postMessage({ type: "opened" }) as Promise<string[]>;

// What macOS lets Tailor do (mac/Permissions.swift), for the terminal at `terminal`.
export type Permission = "appManagement" | "notifications" | "automation";
export type Permissions = Partial<Record<Permission, "allowed" | "denied" | "unknown">>;
export const readPermissions = (terminal?: string) => native!.postMessage({ type: "permissions", terminal }) as Promise<Permissions>;
export const allowPermission = (permission: Permission, terminal?: string) => native!.postMessage({ type: "allow", permission, terminal }) as Promise<Permissions>;
export const reopen = () => native!.postMessage({ type: "reopen" });

export function confirmAction(title: string, message: string, action: string, destructive = true) {
  return native ? (native.postMessage({ type: "confirm", title, message, action, destructive }) as Promise<boolean>) : Promise.resolve(window.confirm(`${title}\n\n${message}`));
}

type Actions = { setState(state: State): void; toast(message: string, error?: boolean): void; agent?: string };
export const ActionsContext = createContext<Actions>(null!);

// Runs a call, takes in the state it answers with, and says what happened or went wrong.
export function useAction() {
  const actions = useContext(ActionsContext);
  const [busy, setBusy] = useState(false);
  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    try {
      const result = await fn();
      if (result && typeof result === "object" && "apps" in result) actions.setState(result as unknown as State);
      if (result && typeof result === "object" && "message" in result) actions.toast(String(result.message));
      return result;
    } catch (e) {
      actions.toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  return { busy, run, ...actions };
}
