/* eslint-disable @next/next/no-img-element -- template images are authenticated API images, not static assets */

/** A letter as printed on A4: the template's header image, the filled-in body, and its footer image. */
export interface LetterPage {
  html: string;
  headerUrl: string | null;
  footerUrl: string | null;
  cancelled?: boolean;
}

/**
 * `html` is the server's filled-in letter: the template was cleaned of
 * anything but formatting when it was saved (sanitizeLetterHtml) and every
 * value put into it was escaped, so it is rendered as it is.
 */
export default function LetterSheet({ letter }: { letter: LetterPage }) {
  return (
    <article className="letterSheet" data-cancelled={letter.cancelled || undefined}>
      {letter.headerUrl && (
        <div className="letterFrame" data-at="header">
          <img src={letter.headerUrl} alt="" />
        </div>
      )}
      <div className="letterBody" dangerouslySetInnerHTML={{ __html: letter.html }} />
      {letter.footerUrl && (
        <div className="letterFrame" data-at="footer">
          <img src={letter.footerUrl} alt="" />
        </div>
      )}
    </article>
  );
}
