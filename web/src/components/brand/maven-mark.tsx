import styles from "./maven-mark.module.css";

type MavenMarkProps = {
  size?: number;
  tone?: "brand" | "espresso";
};

export function MavenMark({ size = 34, tone = "brand" }: MavenMarkProps) {
  return (
    <span
      aria-hidden="true"
      className={`${styles.mark} ${tone === "espresso" ? styles.espresso : ""}`}
      style={{ width: size, height: size, fontSize: size * 0.68 }}
    >
      m
    </span>
  );
}
