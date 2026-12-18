export async function register(): Promise<void> {
  // Next compiles this hook for both Node and Edge. Keep the import inside the
  // positive guard so Webpack excludes Node-only dependencies from Edge builds.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const startupId = process.env.EUREKA_DESKTOP_STARTUP_ID;
    const trace = startupId && /^[a-f0-9]{32}$/.test(startupId)
      ? (event: string) => {
        const elapsedMs = Math.round(process.uptime() * 1000);
        console.info(`${Date.now()} startup=${startupId} node_pid=${process.pid} elapsed_ms=${elapsedMs} ${event}`);
      }
      : undefined;
    const started = performance.now();
    const duration = (since: number) => Math.round(performance.now() - since);
    const stage = async (name: string, run: () => Promise<void>) => {
      const stageStarted = performance.now();
      trace?.(`${name}_started`);
      try {
        await run();
      } catch (error) {
        trace?.(`${name}_failed duration_ms=${duration(stageStarted)}`);
        throw error;
      }
      trace?.(`${name}_ready duration_ms=${duration(stageStarted)}`);
    };

    trace?.("instrumentation_started");
    if (process.env.EUREKA_REMOTE_ACCESS_ADMIN) {
      await stage("remote_access", async () => {
        const { remoteAdminToken } = await import("@/features/remote-access/server/store");
        remoteAdminToken();
      });
    }
    await stage("http_dispatcher", async () => {
      const { configureHttpDispatcher } = await import("@/lib/http-dispatcher");
      configureHttpDispatcher();
    });
    if (process.env.NEXT_PHASE !== "phase-production-build") {
      const automation = () => stage("automation_scheduler", async () => {
        const { startAutomationScheduler } = await import("@/features/automation/runtime/automation-scheduler");
        startAutomationScheduler();
      });
      const subagent = () => stage("subagent_scheduler", async () => {
        const { startSubagentScheduler } = await import("@/features/subagents/server/subagent-schedule-runtime");
        startSubagentScheduler();
      });
      if (trace) {
        // The desktop host closes this private pipe when page startup finishes.
        // Keep both imports out of Next's preparation and the first navigation.
        trace("schedulers_waiting_for_host");
        const startSchedulers = async () => {
          const released = performance.now();
          trace("scheduler_gate_released");
          const automationReady = await automation().then(() => true, () => false);
          const subagentReady = await subagent().then(() => true, () => false);
          const event = automationReady && subagentReady ? "schedulers_ready" : "schedulers_failed";
          trace(`${event} duration_ms=${duration(released)}`);
        };
        process.stdin.once("end", () => void startSchedulers());
        process.stdin.once("error", () => trace("scheduler_gate_failed"));
        process.stdin.resume();
      } else {
        await automation();
        await subagent();
      }
    }
    trace?.(`instrumentation_ready duration_ms=${duration(started)}`);
  }
}
