export type RecordedStep = {
  kind: string;
  label: string;
  path: string;
  locator?: Record<string, string>;
};

export type ReplayInput = { step: number; value: string | boolean };
export type ReplayPlan = { startUrl: string; steps: RecordedStep[] };

export function isRecordingLoginRequest(text: string) {
  return /^(?:(?:请|能不能|能否|可不可以|可以)\s*)?(?:(?:帮我|让我)\s*)?(?:再\s*(?:让我\s*)?)?(?:重新登录|登录(?:一次|一下)|打开(?:侧栏|录制网站|网站|卖家后台)?(?:的)?登录(?:页|页面))(?:\s*(?:吗|吧))?[。！!？?]*$/u.test(text.trim());
}

export function isReplayInput(step: RecordedStep) {
  return step.kind === "fill" || step.kind === "select" || step.kind === "check";
}

export function parseReplayChange(text: string) {
  const explicit = /^(?:回放|复现|replay)(?:刚才的查询|刚才的录制)?[\s，,]+([\s\S]+)$/i.exec(text);
  if (explicit && /[=:：＝]/.test(explicit[1])) {
    const assignments = explicit[1].split(/\r?\n|[,，](?=\s*[^,，=＝:：\n]+[=＝:：])/).map(part => {
      const entry = /^\s*([^=＝:：]+)[=＝:：]([\s\S]*)$/.exec(part);
      if (!entry) throw new Error("请用「回放 第1步=新值」，多个输入可分行填写。");
      return { field: entry[1].trim(), value: entry[2].trim() };
    });
    return { natural: false, assignments };
  }
  const natural = /^([\p{L}\p{N}_\- ]{1,40}?)\s*(?:改成|改为|换成|换为)\s*([\p{L}\p{N}._-]+)[\s，,]*(?:这个\s*)?(?:可以|可不可以|能不能|能否)?\s*(?:帮我)?\s*(?:查(?:询)?|搜索)(?:一下|一遍)?(?:吗|嘛)?[？?。！!]*$/iu.exec(text);
  if (natural) return { natural: true, assignments: [{ field: natural[1].trim(), value: natural[2] }] };
  const idLookup = /^(?:请|能不能|能否|可以|可不可以)?\s*(?:帮我\s*)?(?:请求|查(?:询)?|搜索)(?:一下|下)?\s*(?:这个|该|新的?)?\s*(商品|订单|记录)?\s*(ID|编号)\s*[:：]?\s*([a-z0-9][a-z0-9_.-]{0,79})(?:[\s，,]*(?:帮我\s*)?(?:看一下|看下|看看|显示)\s*(?:查询)?结果)?\s*(?:吗|嘛)?[？?。！!]*$/i.exec(text);
  return idLookup ? { natural: true, assignments: [{ field: idLookup[1] ? `${idLookup[1]}${idLookup[2]}` : null, value: idLookup[3] }] } : null;
}

export function resolveReplayInputs(steps: RecordedStep[], change: NonNullable<ReturnType<typeof parseReplayChange>>, requireAll: boolean): ReplayInput[] {
  if (change.natural && (steps.length !== 2 || !isReplayInput(steps[0])
    || !["click", "enter"].includes(steps[1].kind) || !/查询|搜索|查找|search|lookup/i.test(steps[1].label))) {
    throw new Error("请用「回放 字段名=新值」确认要执行这份录制。");
  }
  const labelKey = (text: string) => text.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
  const available = steps.flatMap((step, index) => isReplayInput(step) ? [{ ...step, index: index + 1 }] : []);
  const inputs: ReplayInput[] = [];
  for (const assignment of change.assignments) {
    const field = assignment.field;
    const ordinal = field === null ? null : /^(?:第\s*)?(\d+)\s*步$/.exec(field)?.[1];
    const matches = available.filter(step => field === null
      ? step.kind === "fill" && /(?:id|编号)$/.test(labelKey(step.label))
      : ordinal ? step.index === Number(ordinal) : labelKey(step.label) === labelKey(field));
    if (matches.length !== 1) throw new Error(`「${field ?? "ID"}」没有对应到唯一的录制输入，请改用步数。`);
    const step = matches[0];
    if (inputs.some(input => input.step === step.index)) throw new Error(`第 ${step.index} 步指定了多个值。`);
    let value: string | boolean = assignment.value;
    if (step.kind === "check") {
      if (/^(true|是|勾选)$/i.test(value)) value = true;
      else if (/^(false|否|取消勾选)$/i.test(value)) value = false;
      else throw new Error(`第 ${step.index} 步请输入 true 或 false。`);
    }
    if (typeof value === "string" && (new TextEncoder().encode(value).length > 256 || /\p{Cc}/u.test(value))) {
      throw new Error(`第 ${step.index} 步的输入过长或包含控制字符。`);
    }
    inputs.push({ step: step.index, value });
  }
  if (requireAll) {
    const missing = available.filter(step => !inputs.some(input => input.step === step.index));
    if (missing.length) throw new Error(`请在回放命令中补上 ${missing.map(step => `第 ${step.index} 步「${step.label}」`).join("、")}。`);
  }
  return inputs;
}
