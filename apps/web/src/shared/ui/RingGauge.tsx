import React from "react";

export interface RingGaugeProps {
  value: number;
  max?: number;
  size?: number;
  strokeWidth?: number;
  tone?: "success" | "accent" | "warning" | "error" | "neutral";
  centerLabel?: string;
  ariaLabel: string;
}

export const RingGauge: React.FC<RingGaugeProps> = React.memo(
  ({
    value,
    max = 100,
    size = 44,
    strokeWidth = 4,
    tone = "success",
    centerLabel,
    ariaLabel,
  }) => {
    const clamped = Math.max(0, Math.min(max, value));
    const pct = max > 0 ? clamped / max : 0;
    const radius = (size - strokeWidth) / 2;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference * (1 - pct);

    return (
      <div
        className="studio-ring"
        style={{ width: size, height: size }}
        role="img"
        aria-label={ariaLabel}
        data-tone={tone}
      >
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="studio-ring-svg"
          aria-hidden="true"
        >
          <circle
            className="studio-ring-track"
            cx={size / 2}
            cy={size / 2}
            r={radius}
            strokeWidth={strokeWidth}
          />
          <circle
            className="studio-ring-fill"
            data-tone={tone}
            cx={size / 2}
            cy={size / 2}
            r={radius}
            strokeWidth={strokeWidth}
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        </svg>
        {centerLabel && (
          <span className="studio-ring-label">{centerLabel}</span>
        )}
      </div>
    );
  }
);

RingGauge.displayName = "RingGauge";
