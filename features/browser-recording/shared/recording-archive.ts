import type { RecordedStep, ReplayInput } from "./recording-replay";
import type { RecordingReplayFailure } from "./recording-replay-bridge";

export const RECORDING_REDACTED = "<eureka:credential>";
export const RECORDING_BODY_LIMIT = 16 * 1024 * 1024;
export const RECORDING_READ_LIMIT = 32 * 1024;

export type RecordedArchiveStep = RecordedStep & { offsetMs?: number; sample?: string | boolean };
export type RecordedHeaders = [string, string][];
export type RecordedExchange = {
  index: number;
  method: string;
  url: string;
  kind: string;
  offsetMs: number;
  status?: number | null;
  headers?: RecordedHeaders;
  responseHeaders?: RecordedHeaders;
  bodyExpected?: boolean;
  bodyIssue?: string;
  responseIssue?: string;
  redirected?: boolean;
  failure?: RecordingReplayFailure;
  sourceRequest?: number;
  initiator?: { type: string; scripts: string[] };
  signing?: { target: ArchiveSignature["target"]; parts: (string | null)[] };
};

export type RecordingBrowserTask =
  | { browserAction: "visual"; browserId: string; args: import("../../workspace/shared/browser-visual").VisualAction }
  | { browserAction: "read"; browserId: string }
  | { browserAction: "open"; browserId: string; page: string }
  | { browserAction: "cookies"; browserId: string; page: string }
  | { browserAction: "login_saved"; browserId: string; page?: string; username?: string; submit?: boolean }
  | { browserAction: "start"; browserId: string; page: string; ticket: string; payload: string }
  | { browserAction: "finish"; browserId: string; page: string }
  | { browserAction: "page"; browserId: string; page: string; steps: RecordedStep[]; inputs: ReplayInput[]; capture?: { ticket: string; payload: string } }
  | { browserAction: "login"; browserId: string; page: string };

export type RecordingBrowserTaskResult = { ok: true; stepCount?: number } | { error: string };
export type BrowserCookiesTaskResult =
  | { ok: true; url: string; cookies: Record<string, string>; cookieHeader: string; count: number }
  | { error: string };
export type BrowserLoginStatus = "logged_in" | "verification_required" | "pending_verification" | "login_failed" | "filled_only";

export type BrowserLoginTaskResult =
  | {
    ok: true;
    status: "filled";
    loginStatus: BrowserLoginStatus;
    filled: true;
    filledUsername: boolean;
    submitted: boolean;
    navigated: boolean;
    username: string;
    domain: string;
    url: string;
    frameUrl?: string;
    verificationHint?: string;
    loginError?: string;
  }
  | {
    ok?: false;
    status?: "not_found" | "multiple_accounts" | "no_login_form";
    domain?: string;
    username?: string;
    usernames?: string[];
    url?: string;
    error: string;
  };

export type ArchiveValue = string | number | boolean | null | ArchiveValue[] | { [key: string]: ArchiveValue };
export type ArchivePath = (string | number)[];
export type ArchiveEdit = {
  location: "query" | "body" | "header" | "path";
  path: ArchivePath;
} & ({ operation: "omit" } | { operation: "set"; value: unknown }
  | { operation: "fromResponse"; step: number; responsePath: ArchivePath }
  | { operation: "runtime"; generator: "timestampMs" | "timestampSeconds" | "uuid" }
  | { operation: "input"; input: string });
export type ArchiveSignature = {
  target: { location: "query" | "header"; name: string };
  parts: ({ kind: "literal"; value: string }
    | { kind: "field"; location: "query" | "body" | "header"; path: ArchivePath }
    | { kind: "fromResponse"; step: number; responsePath: ArchivePath }
    | { kind: "body" })[];
};
export type ArchiveQueryStep = { request: number; edits: ArchiveEdit[]; signature?: ArchiveSignature };
export type ArchiveQueryPlan = ArchiveQueryStep[];

export type ArchivePageTarget = { method: string; url: string };
export type ArchivePageCheck = { step: number; path: ArchivePath };
export type ArchivePageVerification = {
  targetRequest: number;
  requestIndex: number;
  inputSteps: number[];
  responseCheck?: ArchivePageCheck;
};
