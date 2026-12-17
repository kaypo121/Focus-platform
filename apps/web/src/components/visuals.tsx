import type { ReactNode } from 'react';

/** Concentric-ring mark: the product's core idea (attention narrowing onto a goal). */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="14" fill="none" stroke="var(--secondary)" strokeWidth="2" opacity="0.55" />
      <circle cx="16" cy="16" r="8.5" fill="none" stroke="var(--primary)" strokeWidth="2.5" strokeDasharray="38 16" strokeLinecap="round" transform="rotate(-70 16 16)" />
      <circle cx="16" cy="16" r="3" fill="var(--primary)" />
    </svg>
  );
}

/** Circular progress. `value` is 0..1. Children render centred inside. */
export function Ring({
  value,
  size = 168,
  stroke = 12,
  tone = 'primary',
  children,
  label,
}: {
  value: number;
  size?: number;
  stroke?: number;
  tone?: 'primary' | 'secondary' | 'success' | 'warn';
  children?: ReactNode;
  label?: string;
}) {
  const v = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="ring" style={{ width: size, height: size }} role="img" aria-label={label ?? `${Math.round(v * 100)}%`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border)" strokeWidth={stroke} />
        <circle
          className={`ring-arc ${tone}`}
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${c * v} ${c}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <div className="ring-center">{children}</div>
    </div>
  );
}

/** Weekly bars. Last bar is highlighted as "this week". */
export function WeekBars({ data }: { data: { label: string; value: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="bars" role="img" aria-label="Focused time per week">
      {data.map((d, i) => (
        <div key={d.label + i} className="bar-col">
          <div className="bar-track">
            <div
              className={`bar ${i === data.length - 1 ? 'now' : ''}`}
              style={{ height: `${Math.max(4, (d.value / max) * 100)}%` }}
              title={`${d.label}: ${Math.round(d.value / 60)} min`}
            />
          </div>
          <span className="bar-label">{d.label}</span>
        </div>
      ))}
    </div>
  );
}

/** Seven dots for the week; `active` of them lit. */
export function DayDots({ active }: { active: number }) {
  return (
    <div className="dots" role="img" aria-label={`${active} of 7 days active`}>
      {Array.from({ length: 7 }, (_, i) => (
        <span key={i} className={`dot ${i < active ? 'on' : ''}`} />
      ))}
    </div>
  );
}

/** Horizontal meter, `value` 0..1. */
export function Meter({ value, tone = 'primary' }: { value: number; tone?: 'primary' | 'secondary' | 'warn' }) {
  const v = Math.min(1, Math.max(0, value));
  return (
    <div className="meter" role="img" aria-label={`${Math.round(v * 100)}%`}>
      <div className={`meter-fill ${tone}`} style={{ width: `${v * 100}%` }} />
    </div>
  );
}

/** Large decorative rings used behind hero / auth panels. */
export function RingsArt() {
  return (
    <svg className="rings-art" viewBox="0 0 600 600" aria-hidden="true">
      {[280, 224, 168, 112, 56].map((r, i) => (
        <circle key={r} cx="300" cy="300" r={r} fill="none" stroke="currentColor" strokeWidth={i === 2 ? 2 : 1} opacity={0.12 + i * 0.07} strokeDasharray={i % 2 ? '2 10' : undefined} />
      ))}
      <circle cx="300" cy="300" r="168" fill="none" stroke="var(--primary)" strokeWidth="3" strokeDasharray="420 640" strokeLinecap="round" transform="rotate(-100 300 300)" />
      <circle cx="300" cy="300" r="10" fill="var(--primary)" />
    </svg>
  );
}
