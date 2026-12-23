import type { Forecast } from '../api';
import { useI18n } from '../i18n';
import { date, m } from '../format';
import type { useCashDrill } from './Drill';

/** Every stretch of weeks that ends below zero: when it starts, how deep it goes, and when cash is back. */
export interface Short { from: number; to: number; low: number; at: number }
export function shortfalls(closing: number[]): Short[] {
  const out: Short[] = [];
  closing.forEach((v, i) => {
    if (v >= -0.5) return;
    const last = out[out.length - 1];
    if (last && last.to === i - 1) { last.to = i; if (v < last.low) { last.low = v; last.at = i; } } else out.push({ from: i, to: i, low: v, at: i });
  });
  return out;
}

/** The payments, gas aside, that weigh most in the week cash first goes under. */
export function pressing(f: Forecast, w: number, n = 3) {
  return f.categories.filter((c) => c.section === 'payments' && c.id !== 'P_KHAZEEN').map((c) => ({ id: c.id, label: { en: c.en, ar: c.ar }, v: (f.l2[c.id] || [])[w] || 0 }))
    .filter((c) => c.v > 50000).sort((a, b) => b.v - a.v).slice(0, n);
}

/** The money the plan does not have, period by period. Shows nothing when cash stays above zero. */
export function Shortfall({ f, drill, plain }: { f: Forecast; drill: ReturnType<typeof useCashDrill>; plain?: boolean }) {
  const { lang } = useI18n();
  const T = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const c = f.l1.closing, S = shortfalls(c);
  if (!S.length) return null;
  const deep = S.reduce((a, b) => (b.low < a.low ? b : a)), weeks = S.reduce((a, s) => a + s.to - s.from + 1, 0), max = -deep.low;
  const long = { day: 'numeric', month: 'long', year: 'numeric' } as const;
  return (
    <section className={'sf' + (plain ? ' plain' : ' card an-in')} aria-label={T('Cash shortfall', 'عجز النقد')}>
      <div className="sf-top">
        <div>
          <h2>{T(`This plan needs ${m(max)} it does not have`, `تحتاج هذه الخطة إلى ${m(max)} غير متوفرة`)}</h2>
          <p>{T(`Cash first falls below zero in the week of ${date(f.weeks[S[0].from].start, lang, long)}. It ends ${weeks} of ${c.length} weeks below zero. ${m(max)} of funding, or payments moved, covers the deepest point.`,
            `ينخفض النقد عن الصفر أول مرة في أسبوع ${date(f.weeks[S[0].from].start, lang, long)}. ويُقفل ${weeks} من ${c.length} أسبوعًا تحت الصفر. تمويل بمبلغ ${m(max)} أو تأجيل دفعات بقيمته يغطي أعمق نقطة.`)}</p>
        </div>
      </div>
      <ul>
        {S.map((s) => (
          <li key={s.from}>
            <button type="button" onClick={() => drill({ title: T('Closing cash', 'النقد الختامي') + ' · ' + f.weeks[s.at].label, what: 'closing', range: [0, s.at], value: s.low })}>
              <span className="when">{date(f.weeks[s.from].start, lang)} – {date(f.weeks[s.to].end, lang, { day: 'numeric', month: 'short', year: '2-digit' })}</span>
              <span className="bar"><i style={{ width: Math.max(2, (s.low / deep.low) * 100) + '%' }} /></span>
              <b className="num">{m(s.low)}</b>
              <span className="why">{pressing(f, s.from).map((p) => `${p.label[lang === 'ar' ? 'ar' : 'en']} ${m(p.v)}`).join(T(', ', '، '))}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="sf-note">{T('Beside each period: the largest payments, other than gas, in the week cash goes under. Click a period to see everything behind it.', 'بجانب كل فترة: أكبر الدفعات غير الغاز في الأسبوع الذي ينزل فيه النقد عن الصفر. اضغط على الفترة لترى كل ما وراءها.')}</p>
    </section>
  );
}

/** What the bank shows gas really taking out of collections, over the days that have actuals. Null until there are two weeks of them. */
export function gasPaid(v?: { days: number; rows: Array<{ cat: string; actual: number }> } | null) {
  if (!v || v.days < 14) return null;
  const of = (ids: string[]) => v.rows.filter((r) => ids.includes(r.cat)).reduce((a, r) => a + r.actual, 0);
  const sales = of(['R_CASH', 'R_POS', 'R_CUSTOMERS', 'R_TRANSFERS']);
  return sales > 0 ? { share: of(['P_KHAZEEN']) / sales, days: v.days } : null;
}
