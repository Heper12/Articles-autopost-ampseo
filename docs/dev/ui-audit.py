# Автоаудит вёрстки. Запуск: сервер на :4320 (см. docs/reviews/ui-audit.md), затем
# CLIENT_PW=<пароль клиента longclient> python3 docs/dev/ui-audit.py out.json [папка_скриншотов]; сводка: python3 docs/dev/ui-audit-summary.py out.json
import json, sys, os
from playwright.sync_api import sync_playwright
BASE='http://127.0.0.1:4320'
OUT=sys.argv[1]; SHOTS=sys.argv[2] if len(sys.argv)>2 else None
MOCK='/home/claude/amp/docs/dev/seo-mock.js'
CLIENT=('longclient', os.environ.get('CLIENT_PW',''))
WIDTHS=[1440,1024,768,390]
INIT='''
window.__ls=[];
new PerformanceObserver(l=>{for(const e of l.getEntries()){if(e.hadRecentInput)continue;window.__ls.push({v:e.value,t:e.startTime,src:(e.sources||[]).map(s=>{const n=s.node;return n&&n.nodeType===1?(n.tagName.toLowerCase()+(n.id?'#'+n.id:'')+(n.className&&typeof n.className==='string'?'.'+n.className.trim().split(/\\s+/).join('.'):'')):(n?n.nodeName:'?')})})}}).observe({type:'layout-shift',buffered:true});
'''
CHECK='''() => {
 const vw=document.documentElement.clientWidth, out=[];
 const sel=e=>{let s=e.tagName.toLowerCase();if(e.id)s+='#'+e.id;if(typeof e.className==='string'&&e.className.trim())s+='.'+e.className.trim().split(/\\s+/).slice(0,3).join('.');const p=e.parentElement;return (p&&p!==document.body?(p.className&&typeof p.className==='string'?'.'+p.className.trim().split(/\\s+/)[0]+' > ':''):'')+s};
 const vis=e=>{const r=e.getBoundingClientRect();if(!r.width||!r.height)return false;const cs=getComputedStyle(e);return cs.visibility!=='hidden'&&cs.display!=='none'};
 const clips=e=>{let p=e.parentElement;while(p&&p!==document.body){const o=getComputedStyle(p).overflowX;if(o!=='visible')return p;p=p.parentElement}return null};
 if(document.documentElement.scrollWidth>vw+1) out.push({kind:'page-hscroll',sel:'html',d:document.documentElement.scrollWidth-vw});
 for(const e of document.querySelectorAll('body *')){
  if(e.closest('svg')&&e.tagName.toLowerCase()!=='svg')continue;
  if(e.closest('.icon-library,[hidden],template'))continue;
  if(!vis(e))continue;
  const cs=getComputedStyle(e), r=e.getBoundingClientRect();
  // text spilling out of own box
  if(cs.overflowX==='visible'&&e.scrollWidth>e.clientWidth+2&&e.clientWidth>0&&!['INPUT','TEXTAREA','SELECT','svg','IMG','PROGRESS'].includes(e.tagName)&&cs.display!=='inline'){
    out.push({kind:'spill',sel:sel(e),d:e.scrollWidth-e.clientWidth,text:(e.textContent||'').trim().slice(0,60)});
  }
  // beyond viewport (not inside a scroll container)
  const c=clips(e);
  if(!c&&(r.right>vw+1||r.left<-1)&&!e.closest('dialog:not([open])')) out.push({kind:'offscreen',sel:sel(e),d:Math.round(Math.max(r.right-vw,-r.left)),text:(e.textContent||'').trim().slice(0,60)});
  // child outside parent panel/btn
  const p=e.parentElement;
  if(p&&p!==document.body&&getComputedStyle(p).overflowX==='visible'&&cs.position!=='absolute'&&cs.position!=='fixed'){
    const pr=p.getBoundingClientRect();
    if(pr.width>0&&(r.right>pr.right+2||r.left<pr.left-2)&&!/dialog/i.test(p.tagName)) out.push({kind:'exceeds-parent',sel:sel(e),d:Math.round(Math.max(r.right-pr.right,pr.left-r.left)),text:(e.textContent||'').trim().slice(0,60)});
  }
 }
 // dedupe
 const seen=new Set();return out.filter(o=>{const k=o.kind+o.sel;if(seen.has(k))return false;seen.add(k);return true}).slice(0,40);
}'''
def screens(admin=True):
    S=[('new',None),('materials','materials'),('history','history'),('batch','batch'),('calendar','calendar'),('clients','clients'),('guides','guides'),('project','edit-project'),('connections','connections'),('tariff','tariff')]
    if admin:
        S+= [('seo-overview','?view=seo-overview'),('seo-review','?view=seo-review'),('seo-published','?view=seo-published'),('seo-settings','?view=seo-settings')]
        S+= [('ai-settings','?view=seo-ai'),('seo-overview-real','?view=seo-overview&real'),('seo-target','?view=seo-settings#target'),('seo-sources','?view=seo-settings#sources'),('seo-mode','?view=seo-settings#mode'),('menu','menu')]
    return S
res={}
with sync_playwright() as p:
    b=p.chromium.launch()
    def run(name, w, url, prep=None, mock=True, client=False):
        ctx=b.new_context(viewport={'width':w,'height':900 if w>500 else 844}, device_scale_factor=1)
        page=ctx.new_page(); errs=[]
        page.on('console', lambda m: errs.append(m.text) if m.type=='error' else None)
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.add_init_script(INIT)
        if mock: page.add_init_script(path=MOCK)
        if client:
            page.goto(BASE+'/client/'); page.fill('input[name=login]',CLIENT[0]); page.fill('input[name=password]',CLIENT[1]); page.click('button[type=submit]'); page.wait_for_load_state('networkidle')
            if url!='login': page.wait_for_timeout(800)
        else:
            page.goto(BASE+'/'+(url if url and url.startswith('?') else '')); page.wait_for_selector('.page-head, .seo-head, h1', timeout=8000)
        page.wait_for_timeout(600)
        try:
            if prep: prep(page)
        except Exception as e: errs.append('PREP '+str(e)[:200])
        page.wait_for_timeout(2500)
        r=page.evaluate(CHECK); ls=page.evaluate('window.__ls')
        cls=sum(x['v'] for x in ls)
        if SHOTS: page.screenshot(path=f'{SHOTS}/{name}-{w}.png', full_page=True)
        res[f'{name}@{w}']={'overflow':r,'cls':round(cls,4),'shifts':[x for x in ls if x['v']>0.005][:6],'console':errs[:8]}
        ctx.close()
    def click(sel):
        # навигация может быть в свёрнутом мобильном меню — кликаем из страницы
        return lambda pg: (pg.click(sel) if sel == '.menu-toggle' else pg.evaluate('s=>document.querySelector(s).click()', sel), pg.wait_for_timeout(700))
    def batch(pg):
        pg.evaluate("localStorage.setItem('irinochi-project','54db09c6-d567-4438-84d7-3d661a6aec16')"); pg.reload(); pg.wait_for_timeout(1200)
        pg.evaluate("document.querySelector('nav [data-action=history]').click()"); pg.wait_for_timeout(900); pg.click('.batch-row >> nth=0')
    for w in WIDTHS:
        for name,arg in screens():
            if arg and arg.startswith('?'):
                real = arg.endswith('&real')
                url, _, step = arg.replace('&real','').partition('#')
                prep = None
                if step == 'target': prep = lambda pg: (pg.click('.wizard-step[data-id=target]'), pg.wait_for_timeout(500), pg.click('[data-action=seo-detect]'), pg.wait_for_timeout(1500))
                elif step: prep = (lambda st: lambda pg: (pg.click(f'.wizard-step[data-id={st}]'), pg.wait_for_timeout(500)))(step)
                run(name,w,url,prep,mock=not real); continue
            if arg == 'menu':
                if w <= 900: run(name,w,None,click('.menu-toggle'))
                continue
            prep={None:None,'materials':click('nav [data-action=materials]'),'history':click('nav [data-action=history]'),'batch':batch,'calendar':click('nav [data-action=calendar]'),'clients':click('nav [data-action=clients]'),'guides':click('#openGuides'),'edit-project':click('[data-action=edit-project]'),'connections':click('.context [data-action=connections]'),'tariff':click('[data-action=tariff]')}[arg]
            run(name,w,None,prep)
        run('client-login',w,None,mock=False,prep=None) if False else None
        # client portal
        ctx=None
        run('client-portal',w,'portal',client=True,mock=False)
        run('client-portal-calendar',w,'portal',client=True,mock=False,prep=click('nav [data-action=calendar]'))
    # login page
    for w in WIDTHS:
        ctx=b.new_context(viewport={'width':w,'height':800}); page=ctx.new_page(); page.goto(BASE+'/client/'); page.wait_for_timeout(500)
        r=page.evaluate(CHECK); res[f'client-login@{w}']={'overflow':r,'cls':0,'console':[]}
        if SHOTS: page.screenshot(path=f'{SHOTS}/client-login-{w}.png', full_page=True)
        ctx.close()
    b.close()
json.dump(res, open(OUT,'w'), ensure_ascii=False, indent=1)
tot=sum(len(v['overflow']) for v in res.values()); bad=[k for k,v in res.items() if v['cls']>0.05]
print('screens',len(res),'overflow items',tot,'cls>0.05',bad, 'console', sum(len(v['console']) for v in res.values()))
