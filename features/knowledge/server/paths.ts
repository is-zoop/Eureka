const profile = /^knowledge-source-profiles\/[A-Za-z0-9_-]{1,100}$/;
const task = /^knowledge-sources\/[1-9]\d*$/;
const share = /^knowledge-bases\/[1-9]\d*\/shares\/[1-9]\d*$/;
const paths: Record<string, RegExp[]> = {
  GET: [
    /^business-categories$/,
    /^knowledge-bases\/[1-9]\d*\/(publication|shares|shares\/users)$/,
    /^knowledge-source-profiles$/, /^knowledge-source-profiles\/[A-Za-z0-9_-]{1,100}\/bindings$/,
    /^knowledge-bases\/[1-9]\d*\/sources$/, /^knowledge-sources\/[1-9]\d*\/runs$/,
    /^marketplace\/knowledge-bases$/,
    /^marketplace\/knowledge-bases\/[1-9]\d*\/documents(?:\/[1-9]\d*)?$/,
    /^knowledge\/context-info$/, /^knowledge-bases\/available$/,
    /^knowledge-bases\/[1-9]\d*(?:\/documents)?$/,
    /^knowledge-documents\/[1-9]\d*$/,
    /^knowledge-shares\/received\/[1-9]\d*\/documents(?:\/[1-9]\d*)?$/,
  ],
  POST: [
    /^knowledge-bases\/[1-9]\d*\/(submit-review|withdraw-review|unpublish|shares|shares\/revoke)$/,
    /^knowledge-source-profiles$/, /^knowledge-source-profiles\/[A-Za-z0-9_-]{1,100}\/revoke$/,
    /^knowledge-bases\/[1-9]\d*\/sources\/setup\/(browse|test|create)$/,
    /^knowledge-sources\/[1-9]\d*\/(sync|restore)$/,
    /^marketplace\/knowledge-bases\/[1-9]\d*\/favorite$/, /^knowledge-bases\/[1-9]\d*\/subscribe$/,
    /^knowledge-bases$/, /^knowledge-bases\/[1-9]\d*\/documents$/, /^knowledge-documents\/[1-9]\d*\/retry$/, /^knowledge\/(search|context|catalog)$/],
  PATCH: [share, profile, task, /^knowledge-(bases|documents)\/[1-9]\d*$/],
  DELETE: [share, profile, task, /^knowledge-bases\/[1-9]\d*\/subscribe$/, /^knowledge-(bases|documents)\/[1-9]\d*$/],
};

export function allowedKnowledgePath(method: string, parts: string[]) {
  if (!parts.every(part => /^[A-Za-z0-9_-]+$/.test(part))) return false;
  return Object.hasOwn(paths, method) && paths[method].some(pattern => pattern.test(parts.join("/")));
}
