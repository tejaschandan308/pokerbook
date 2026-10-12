"use client";

import { AnimatePresence, motion } from "framer-motion";
import { SERIF, monoLabel } from "./styles";

const ease = [0.2, 0.7, 0.2, 1] as const;

export const statVariants = {
  hidden: { opacity: 0, y: 8 },
  show: { opacity: 1, y: 0, transition: { duration: 0.35, ease } },
};

/**
 * Header stat used on the active, final-count and summary screens. The value
 * scales down on narrow phones and wraps rather than truncating.
 */
export function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <motion.div
      variants={statVariants}
      style={{
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        border: "1px solid var(--rule)",
        background: "var(--bg-card)",
        padding: "12px 12px 14px",
      }}
    >
      <p style={{ ...monoLabel, letterSpacing: "0.12em", lineHeight: 1.35 }}>{label}</p>
      <div style={{ marginTop: 8, overflow: "hidden", position: "relative" }}>
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.p
            key={value}
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 10 }}
            transition={{ duration: 0.22, ease }}
            className="tnum"
            style={{
              fontFamily: SERIF,
              fontSize: "clamp(19px, 5.4vw, 26px)",
              fontWeight: 400,
              lineHeight: 1.1,
              letterSpacing: "-0.01em",
              color: "var(--ink)",
              overflowWrap: "anywhere",
            }}
          >
            {value}
          </motion.p>
        </AnimatePresence>
      </div>
    </motion.div>
  );
}
