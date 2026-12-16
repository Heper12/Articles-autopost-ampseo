import json,sys,collections
r=json.load(open(sys.argv[1]))
g=collections.defaultdict(list); sh=collections.defaultdict(list); con=collections.defaultdict(list)
for k,v in r.items():
  for o in v['overflow']: g[(o['kind'],o['sel'][:80])].append((k,o['d'],o.get('text','')[:30]))
  for s in v.get('shifts',[]): sh[tuple(s['src'][:3])].append((k,round(s['v'],3)))
  for c in v['console']: con[c[:120]].append(k)
for (kind,sel),L in sorted(g.items(),key=lambda x:-len(x[1])): print(f'{kind:15} {sel:80} n={len(L)} max={max(x[1] for x in L)} e.g. {L[0][0]} "{L[0][2]}"')
print('--- shifts');[print(s,len(L),L[:4]) for s,L in sh.items()]
print('--- console');[print(c,L[:4]) for c,L in con.items()]
