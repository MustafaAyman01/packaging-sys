import { EMPTY_DATA_TEMPLATE, STORAGE_KEY } from "../constants/emptyDataTemplate";

export function loadData() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return { ...EMPTY_DATA_TEMPLATE, ...JSON.parse(saved) };
  } catch (e) {}
  return EMPTY_DATA_TEMPLATE;
}
