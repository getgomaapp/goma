import { ArrowRight, ArrowLeft, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { labels } from "./model";
export const colors = ["mint", "yellow", "red"];
export function Seed() {
  return <img src="./seed.svg" className="seed" alt="" />;
}
export function Btn({
  children,
  on,
  color = "",
  icon: Icon = ArrowRight,
  disabled = false,
  submit = false,
}: {
  children: ReactNode;
  on?: () => void;
  color?: string;
  icon?: LucideIcon;
  disabled?: boolean;
  submit?: boolean;
}) {
  return (
    <button
      className={"btn " + color}
      type={submit ? "submit" : "button"}
      onClick={on}
      disabled={disabled}
    >
      {children}
      <Icon aria-hidden />
    </button>
  );
}
export function Head({
  title,
  back,
  tag,
}: {
  title: string;
  back: () => void;
  tag: string;
}) {
  return (
    <>
      <header>
        <button className="square" aria-label="戻る" onClick={back}>
          <ArrowLeft />
        </button>
        <b>{tag}</b>
        <strong>goma</strong>
      </header>
      <h1>{title}</h1>
    </>
  );
}
export function Chip({ v }: { v: (typeof labels)[number] }) {
  return <span className={"chip " + colors[labels.indexOf(v)]}>{v}</span>;
}
export function Day({ n }: { n: number }) {
  return <time>{new Date(n).toLocaleDateString("ja-JP")}</time>;
}
