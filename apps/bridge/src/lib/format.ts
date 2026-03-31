/** 设计稿式 Bridge ID 缩写 */
export function shortBridgeId(id: string): string {
  const x = id.replace(/-/g, "");
  if (x.length < 12) return id;
  return `${x.slice(0, 4)}·${x.slice(4, 8)}·${x.slice(8, 12)}·…`;
}

export function sessionStateLabel(state: string): string {
  if (state === "running") return "运行中";
  if (state === "ended") return "已结束";
  return state;
}
