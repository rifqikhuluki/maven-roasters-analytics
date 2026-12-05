import styles from "./dashboard-shell.module.css";

type DashboardModulePageProps = {
  moduleName: string;
  nextTask: string;
  description: string;
};

export function DashboardModulePage({ moduleName, nextTask, description }: DashboardModulePageProps) {
  return (
    <section className={styles.moduleFoundation} aria-label={`${moduleName} module foundation`}>
      <div className={styles.moduleFoundationTop}>
        <span className={styles.moduleEyebrow}>SHARED WORKSPACE FOUNDATION</span>
        <span className={styles.foundationBadge}>FE-01</span>
      </div>
      <h2>{moduleName} workspace</h2>
      <p>{description}</p>
      <div className={styles.foundationDivider} />
      <div className={styles.foundationContext}>
        <span>Current foundation</span>
        <strong>Navigation and URL filter context are ready</strong>
      </div>
      <p className={styles.moduleTaskNote}>
        Module analytics are scheduled for <strong>{nextTask}</strong>. This shell does not show fixture metrics or claim a live analytical result.
      </p>
    </section>
  );
}
