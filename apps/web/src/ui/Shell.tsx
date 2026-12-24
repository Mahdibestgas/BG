import { SchemeSwitch } from './SchemeSwitch';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { api } from '../api';
import { useSession } from '../App';
import { useI18n } from '../i18n';
import { currentScheme, onSystemScheme, setScheme, type Scheme } from '../theme';

const ICONS: Record<string, string> = {
  org: 'M8 3h4v4H8zM3 13h4v4H3zM13 13h4v4h-4zM10 7v3M5 13v-3h10v3', explore: 'M9 15a6 6 0 100-12 6 6 0 000 12zM13.5 13.5L17 17M6.5 10V8M9 10V6.5M11.5 10V9', versus: 'M5 16V8h3v8M12 16V4h3v12M3 16h14', control: 'M10 3l6 2v5c0 4-3 6-6 7-3-1-6-3-6-7V5zM7.5 10l2 2 3.5-4', approve: 'M10 17a7 7 0 110-14 7 7 0 010 14zM7 10l2 2 4-4',
  upload: 'M10 13V4M6.5 7.5L10 4l3.5 3.5M4 13v3h12v-3', compare: 'M7 4L4 7l3 3M4 7h9M13 10l3 3-3 3M16 13H7', companies: 'M4 17V4h7v13M11 8h5v9M6.5 7h2M6.5 10h2M6.5 13h2M13 11h1M13 14h1M3 17h14',
  overview: 'M3 15l4-5 3 3 6-8', cash: 'M3 5h14M3 10h14M3 15h14', balances: 'M3 6h14v9H3zM3 9h14',
  variance: 'M4 10h5M11 10h5M10 5v10', analysis: 'M4 16V9M10 16V4M16 16v-5', tasks: 'M4 6l1.5 1.5L8 5M4 13l1.5 1.5L8 12M11 6.5h5M11 13.5h5', board: 'M5 3h10v14H5zM8 7h4M8 10h4M8 13h2', pnl: 'M3 16h14M5 13l3-4 3 2 4-6', look: 'M10 3a7 7 0 100 14c1 0 1.5-.8 1-1.6-.6-1 0-2.4 1.4-2.4H15a2 2 0 002-2 7 7 0 00-7-8z', activity: 'M10 4v6l3 2M10 17a7 7 0 110-14 7 7 0 010 14z', budget: 'M4 3h12v14H4zM7 7h6M7 10h6M7 13h3', people: 'M7 9a3 3 0 100-6 3 3 0 000 6zM2 17c0-3 2.5-5 5-5s5 2 5 5M14 9a2.5 2.5 0 100-5M15 12c2 .5 3 2.4 3 5'
};
const Icon = ({ k }: { k: string }) => <svg viewBox="0 0 20 20" aria-hidden="true"><path d={ICONS[k]} strokeLinecap="round" strokeLinejoin="round" /></svg>;

export function Shell({ children }: { children: ReactNode }) {
  const s = useSession();
  const { t, lang, setLang } = useI18n();
  const where = useLocation().pathname.replace(/^(\/business-plan)\/.*/, '$1');   // the sheets of one workbook are one page: moving between them must not open the file again
  const [scheme, setSch] = useState<Scheme>(currentScheme);
  useEffect(() => onSystemScheme(setSch), []);
  void scheme;
  const name = lang === 'ar' && s.tenant.nameAr ? s.tenant.nameAr : s.tenant.name;
  const L = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const fin = s.me.role === 'owner' || s.me.role === 'finance';
  // on a phone the menu is one sliding row: bring the open page to its middle, so its name is never cut
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const fit = () => { const n = nav.current, a = n?.querySelector('a.active'); if (!n || !a || n.scrollWidth <= n.clientWidth) return; const b = n.getBoundingClientRect(), r = a.getBoundingClientRect(); n.scrollBy({ left: r.left + r.width / 2 - (b.left + b.width / 2) }); };
    fit(); void document.fonts?.ready.then(fit); window.addEventListener('resize', fit); return () => window.removeEventListener('resize', fit);
  }, [where, lang]);
  // my open tasks, beside the menu entry: read when the page opens, comes back into view, or a task changes
  const [todo, setTodo] = useState<{ open: number; overdue: number }>({ open: 0, overdue: 0 }), role = s.me.role, company = s.me.tenantId;
  useEffect(() => {
    if (role === 'viewer') return;
    let at = 0;
    const read = () => { at = Date.now(); api<{ open: number; overdue: number }>('GET', '/api/budget/tasks/count').then(setTodo).catch(() => undefined); };
    const back = () => { if (document.visibilityState === 'visible' && Date.now() - at > 300_000) read(); };
    read(); window.addEventListener('cf13:tasks', read); document.addEventListener('visibilitychange', back);
    return () => { window.removeEventListener('cf13:tasks', read); document.removeEventListener('visibilitychange', back); };
  }, [role, company]);
  // the order the work happens: study and plan, budget, forecast, reports, then administration
  const groups: Array<{ h: string; links: Array<[string, string, string]> }> = s.me.role === 'contributor'
    ? [{ h: '', links: [['/tasks', 'tasks', L('My tasks', 'مهامي')], ['/budget', 'budget', L('Study, plan and budget', 'الدراسة والخطة والميزانية')], ['/reports/budget-explorer', 'analysis', L('Explore and export', 'استكشاف وتصدير')]] }]
    : [
      ...(fin ? [{ h: L('Plan and budget', 'الخطة والميزانية'), links: [['/business-plan', 'board', L('Business plan', 'خطة العمل')], ['/structure', 'org', L('Company structure', 'هيكل الشركة')], ['/budget', 'budget', L('Department budgets', 'ميزانيات الإدارات')], ['/reports/budget-explorer', 'explore', L('Budget explorer', 'مستكشف الميزانية')], ['/reports/budget-vs-actual', 'versus', L('Budget vs actual', 'الميزانية والفعلي')], ['/tasks', 'tasks', L('Tasks and reviews', 'المهام والمراجعات')]] as Array<[string, string, string]> }] : []),
      { h: L('Cash', 'النقد'), links: [['/', 'overview', t('nav_overview')], ['/cash-flow', 'cash', t('nav_cash')], ['/analysis', 'analysis', t('nav_analysis')], ['/variance', 'variance', t('nav_variance')], ['/pnl', 'pnl', t('nav_pnl')], ...(fin ? [['/cash-control', 'control', L('Cash control and ROI', 'رقابة النقد والعائد')]] as Array<[string, string, string]> : []), ['/board', 'approve', t('nav_board')]] },
      { h: L('Cash plan files', 'ملفات خطة النقد'), links: [['/balances', 'balances', t('nav_balances')], ...(fin ? [['/plans/import', 'upload', L('Load a cash plan', 'تحميل خطة نقد')]] as Array<[string, string, string]> : []), ['/reports/compare', 'compare', L('Compare plans', 'مقارنة الخطط')]] },
      ...(fin ? [{ h: L('Administration', 'الإدارة'), links: [...(s.me.role === 'owner' ? [['/people', 'people', L('People and invitations', 'الفريق والدعوات')], ['/look', 'look', t('nav_brand')]] as Array<[string, string, string]> : []), ...(s.me.platformOwner ? [['/companies', 'companies', L('Companies', 'الشركات')]] as Array<[string, string, string]> : []), ['/activity', 'activity', t('nav_activity')]] as Array<[string, string, string]> }] : [])
    ];
  return (
    <div className="app">
      <aside className="side">
        {s.hasLogo ? (
          <div className="co">
            <div className="mark"><img src={'/api/tenant/logo?v=' + encodeURIComponent(s.logoVersion)} alt="" /></div>
            <div><b>{name}</b><span>{t('product')}</span></div>
          </div>
        ) : name.toLowerCase() !== 'best gas' ? (
          // a company without its own logo: the Khitta mark and the company name
          <div className="co co-kh">
            <img className="co-emblem" src="/khitta-mark.svg" alt="" />
            <div className="co-words"><b>{name}</b><span>{t('product')}</span></div>
          </div>
        ) : (
          // Best Gas's own identity: the round emblem and the bilingual wordmark (light version, made for dark grounds)
          <div className="co co-bg">
            <img className="co-emblem" src="/bestgas-logo.png" alt="" />
            <div className="co-words">
              <img className="co-wordmark wm-night" src="/bestgas-wordmark-light.png" alt={name} /><img className="co-wordmark wm-day" src="/bestgas-wordmark.png" alt="" aria-hidden="true" />
              <span>{t('product')}{name.toLowerCase() !== 'best gas' ? ' · ' + name : ''}</span>
            </div>
          </div>
        )}
        <nav className="nav" ref={nav} aria-label={t('product')}>
          {groups.map((g, i) => <div className="nav-g" key={i}>{g.h && <div className="nav-h">{g.h}</div>}{g.links.map(([to, k, label]) => <NavLink key={to} to={to} end={to === '/' || to === '/budget'}><Icon k={k} />{label}{to === '/tasks' && todo.open > 0 && <span className={'nb' + (todo.overdue ? ' late' : '')} aria-label={L(`${todo.open} open`, `${todo.open} مفتوحة`)}>{todo.open}</span>}</NavLink>)}</div>)}
        </nav>
        <div className="side-foot">
          {s.me.companies.length > 1 && (
            <select aria-label={t('switchCompany')} value={s.me.tenantId} onChange={(e) => s.switchTo(e.target.value)}>
              {s.me.companies.map((c) => <option key={c.id} value={c.id}>{lang === 'ar' && c.nameAr ? c.nameAr : c.name}</option>)}
            </select>
          )}
          <div className="side-row">
            <button type="button" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{t('lang')}</button>
            <SchemeSwitch />
          </div>
          <div className="acct">
            <NavLink className="who" to="/account" title={(lang === 'ar' ? 'حسابي: ' : 'My account: ') + s.me.account.email}>{s.me.account.name}</NavLink>
            <button type="button" onClick={() => s.signOut()}>{t('signOut')}</button>
          </div>
        </div>
      </aside>
      <main id="main">
        {s.plan?.demo && <div className="demo" role="note"><b>{t('demo')}</b> {t('demoText')}{(s.me.role === 'owner' || s.me.role === 'finance') && <> <NavLink className="link" to="/plans/import">{L('Load your plan file', 'حمّل ملف خطتك')}</NavLink></>}</div>}
        <div className="route-bar" key={'bar' + where} aria-hidden="true" />
        <div className="route-in" key={where}>{children}</div>
      </main>
    </div>
  );
}
