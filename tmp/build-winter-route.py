import json
from pathlib import Path

workspace = Path(__file__).resolve().parent.parent
topology = json.loads((workspace / 'tmp/japan-route-world-50m.json').read_text(encoding='utf-8-sig'))
japan = next(g for g in topology['objects']['countries']['geometries'] if str(g.get('id')) == '392')
scale = topology['transform']['scale']
translate = topology['transform']['translate']

def decode_arc(index):
    arc = topology['arcs'][index if index >= 0 else ~index]
    x = y = 0
    result = []
    for dx, dy in arc:
        x += dx
        y += dy
        result.append([round(x * scale[0] + translate[0], 5), round(y * scale[1] + translate[1], 5)])
    return result if index >= 0 else result[::-1]

def decode_ring(indices):
    points = []
    for index in indices:
        arc = decode_arc(index)
        points.extend(arc if not points else arc[1:])
    return points

geometry = {'type': 'Feature', 'properties': {'name': 'Japan', 'source': 'Natural Earth, world-atlas@2.0.2'},
            'geometry': {'type': 'MultiPolygon', 'coordinates': [[decode_ring(ring) for ring in poly] for poly in japan['arcs']]}}
assert len(geometry['geometry']['coordinates']) == 34
template = (workspace / 'tmp/japan-geography-fuji.template.html').read_text(encoding='utf-8')
output = Path(r'C:\Users\35552\.codex\visualizations\2026\10\30\01a18c01-7556-7382-ba00-cc0ff55db1b0\japan-winter-routes.html')
output.write_text(template.replace('__JAPAN_GEOMETRY__', json.dumps(geometry, separators=(',', ':'))), encoding='utf-8')
fragment = output.read_text(encoding='utf-8')
script = fragment.split('<script>')[-1].split('</script>')[0]
(workspace / 'tmp/japan-winter-route-script.js').write_text(script, encoding='utf-8')
wrapper = '''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>富士山、河口湖与东京京都｜旅行地图</title>
<style>
:root{color-scheme:light dark;--font-size-base:14px;--background:light-dark(#fff,#181a1b);--foreground:light-dark(#20252a,#e6eaed);--muted:light-dark(#edf0ed,#2c3134);--muted-foreground:light-dark(#606970,#b2bdc2);--border:light-dark(#d5dadd,#444d53);--primary:light-dark(#263d49,#d9e6ec);--primary-foreground:light-dark(#fff,#19262d);--viz-series-1:light-dark(#147d80,#60c8ca);--viz-series-2:light-dark(#b46c23,#edb36f);--card:light-dark(#f6f7f7,#24292c)}
*{box-sizing:border-box}body{margin:0;background:var(--background);color:var(--foreground);font:400 var(--font-size-base)/1.65 system-ui,"Microsoft Yahei",sans-serif}main{max-width:860px;margin:auto;padding:24px 20px 40px}h2{font-size:1.3em;font-weight:500;margin:0}strong{font-weight:500}button{font:inherit;cursor:pointer}a{color:var(--viz-series-1);text-underline-offset:3px}.btn{padding:7px 12px;border:1px solid var(--border);border-radius:7px;background:var(--background);color:var(--foreground)}.btn[aria-pressed=true]{background:var(--primary);color:var(--primary-foreground)}.viz-controls{display:flex;flex-wrap:wrap;gap:8px}.card{padding:12px;background:var(--card);border:1px solid var(--border);border-radius:8px}.text-small{font-size:.86em}.text-muted{color:var(--muted-foreground)}.tabular-nums{font-variant-numeric:tabular-nums}summary{cursor:pointer}button:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid var(--viz-series-1);outline-offset:3px}@media(pointer:coarse){.btn{min-height:44px}}@media(max-width:540px){main{padding:16px 12px 28px}}
</style></head><body><main>'''
standalone = workspace / 'docs/japan-winter-route-map-2027.html'
standalone.write_text(wrapper + fragment + '</main></body></html>', encoding='utf-8')
print(json.dumps({'file': str(output), 'bytes': output.stat().st_size, 'polygons': len(geometry['geometry']['coordinates'])}))
