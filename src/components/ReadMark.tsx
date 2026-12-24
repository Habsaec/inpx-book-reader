import { t } from '../i18n';

/** Keep the rating on the left and the read ribbon on the right. */
export default function ReadMark() {
  return (
    <img
      src="/read-ribbon.webp"
      className="read-badge pointer-events-none absolute top-0 right-[3%] z-[6] h-auto"
      alt={t('common.read')}
      title={t('common.read')}
    />
  );
}
