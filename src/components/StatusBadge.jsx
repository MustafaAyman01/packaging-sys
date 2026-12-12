import { STATUS_LABELS } from "../constants/labels";

const STATUS_CLASS = {
  paid: "badge-success",
  partial: "badge-warning",
  confirmed: "badge-info",
  draft: "badge-neutral",
  cancelled: "badge-danger",
};

export function StatusBadge({ status }) {
  return <span className={`badge ${STATUS_CLASS[status] || STATUS_CLASS.draft}`}>{STATUS_LABELS[status]}</span>;
}
