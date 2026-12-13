import React from 'react';
import { Send } from 'lucide-react';
import { getLocale, t } from '../i18n';
import type { Book, ServerConfig } from '../types';
import { theme } from '../lib/appTheme';
import { isLocalOnlyBookId } from '../lib/importExternalBook';
import { downloadFormatLabel } from '../lib/downloadFormatPreference';
import { fetchEreaderOptions, saveEreaderEmail, sendToEreader, type EreaderOptions } from '../lib/inpxClient';
import DragSheet from '../ui/DragSheet';
import { SheetDragHandle, sheetPanelClass } from '../ui/SheetChrome';
import Button from '../ui/Button';

type Props = {
  book: Book;
  config: ServerConfig;
  children: (open: () => void, label: string, icon: React.ReactNode) => React.ReactNode;
};

export default function SendToEreader({ book, config, children }: Props) {
  const [open, setOpen] = React.useState(false);
  const [options, setOptions] = React.useState<EreaderOptions>();
  const [editingAddress, setEditingAddress] = React.useState(false);
  const [address, setAddress] = React.useState('');
  const [format, setFormat] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [done, setDone] = React.useState('');
  const id = React.useId();
  const bookFormatsRef = React.useRef(book.downloadFormats);
  bookFormatsRef.current = book.downloadFormats;
  const formats = options?.formats ?? book.downloadFormats ?? ['epub2'];
  React.useEffect(() => {
    if (!open) return;
    let active = true;
    fetchEreaderOptions(config, book.id).then(data => {
      if (!active) return;
      const available = data.formats ?? bookFormatsRef.current ?? ['epub2'];
      setOptions(data);
      setAddress(data.email || '');
      setFormat(available.includes('epub2') ? 'epub2' : available[0] || '');
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [open, config, book.id]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !options) return;
    setBusy(true);
    setError('');
    try {
      if (!options.email || editingAddress) {
        await saveEreaderEmail(config, address.trim());
        const updated = await fetchEreaderOptions(config, book.id);
        setOptions(updated);
        setEditingAddress(false);
        if (updated.formats && !updated.formats.includes(format)) setFormat(updated.formats[0] || '');
        return;
      }
      const result = await sendToEreader(config, book.id, format);
      window.dispatchEvent(new CustomEvent('inpx-ereader-sent', {
        detail: {
          config,
          id: book.id,
          title: book.title,
          author: book.author || (book.authors && book.authors.length ? book.authors.join(', ') : ''),
        },
      }));
      setDone(result.message || t('yearReview.sent'));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('readerMail.failed'));
    } finally {
      setBusy(false);
    }
  }

  if (isLocalOnlyBookId(book.id)) return null;
  const label = t('readerMail.send');
  return <>
    {children(() => { setOptions(undefined); setError(''); setDone(''); setEditingAddress(false); setOpen(true); }, label, <Send className="size-5 shrink-0" aria-hidden />)}
    <DragSheet open={open} onClose={() => setOpen(false)} labelledBy={id} zClass="z-[550]" className={`${sheetPanelClass} px-5 pt-4 ${theme.text}`}>
      <SheetDragHandle />
      <form className="flex flex-col gap-3 pb-5 overflow-y-auto" onSubmit={submit}>
        <h2 id={id} className="font-serif font-bold text-xl">{label}</h2>
        <p className="break-words">{book.title}</p>
        {error && <p role="alert" className="text-[var(--app-danger)]">{error}</p>}
        {done ? <p role="status">{done}</p> : !options ? (!error && t('common.loading')) :
          options.configured === false ? <p>{t('readerMail.off')}</p> : (!options.email || editingAddress) ? <>
            <label>{t('readerMail.email')}
              <input type="email" required autoCapitalize="none" value={address} onChange={e => setAddress(e.target.value)}
                className="block w-full mt-1 p-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)]" />
            </label>
            <Button type="submit" disabled={busy || !address.trim()}>{t('common.save')}</Button>
          </> : <>
            <p className={`break-all ${theme.textMuted}`}>{options.email}</p>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setEditingAddress(true)}>{t('common.edit')}</Button>
            {options.sentAt && <p>{t('yearReview.sent')} · {new Date(options.sentAt).toLocaleDateString(getLocale())}</p>}
            {formats.length ? <>
              <label>{t('readerMail.format')}
                <select value={format} disabled={busy} onChange={e => setFormat(e.target.value)}
                  className="block w-full mt-1 p-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)]">
                  {formats.map(f => <option key={f} value={f}>{downloadFormatLabel(f)}</option>)}
                </select>
              </label>
              <Button type="submit" disabled={busy || !format}>{busy ? t('readerMail.sending') : options.sentAt ? t('readerMail.again') : t('readerMail.submit')}</Button>
            </> : <p>{t('readerMail.empty')}</p>}
          </>}
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>{done || busy ? t('common.close') : t('common.cancel')}</Button>
      </form>
    </DragSheet>
  </>;
}
