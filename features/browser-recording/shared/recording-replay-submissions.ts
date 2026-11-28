type Submission = { sessionId: string; requests: Map<string, AbortController> };

// A later prompt can be rejected while an earlier prompt is waiting for the
// native browser. Keep their request identities separate until settlement.
export class RecordingReplaySubmissions {
  private submissions = new Map<string, Submission>();

  add(clientId: string, sessionId: string) {
    this.submissions.set(clientId, { sessionId, requests: new Map() });
  }

  clientFor(sessionId: string) {
    return [...this.submissions].findLast(([, submission]) => submission.sessionId === sessionId)?.[0];
  }

  claim(clientId: string, sessionId: string, requestId: string) {
    const submission = this.submissions.get(clientId);
    if (submission?.sessionId !== sessionId || submission.requests.has(requestId)) return;
    const controller = new AbortController();
    submission.requests.set(requestId, controller);
    return controller;
  }

  closeRequest(requestId: string) {
    for (const submission of this.submissions.values()) submission.requests.get(requestId)?.abort();
  }

  release(clientId: string, requestId: string, controller: AbortController) {
    const requests = this.submissions.get(clientId)?.requests;
    if (requests?.get(requestId) === controller) requests.delete(requestId);
  }

  remove(clientId: string) {
    const submission = this.submissions.get(clientId);
    if (!submission) return;
    for (const request of submission.requests.values()) request.abort();
    this.submissions.delete(clientId);
  }

  retainSession(sessionId: string) {
    for (const [clientId, submission] of this.submissions) {
      if (submission.sessionId !== sessionId) this.remove(clientId);
    }
  }

  clear() {
    for (const clientId of this.submissions.keys()) this.remove(clientId);
  }
}
