import styles from "./design-lab.module.css";

export function SectionHeading({ number, title, description }: { number: string; title: string; description: string }) {
  return (
    <div className={styles.sectionHeading}>
      <span className={styles.sectionNumber}>{number}</span>
      <div>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
    </div>
  );
}
