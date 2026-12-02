// The storyboard chooses targets. This scene owns the persistent SVG and the visual clock.
const stages = {
  S01: { lights: 0, trace: 0, links: 0, field: .47, rings: 1 },
  S02: { lights: 3, trace: .86, links: 0, field: .78, rings: 1 },
  S03: { lights: 8, trace: 1, links: 5, field: .87, rings: 2 },
  S04: { lights: 4, trace: .25, links: 5, field: .84, rings: 2 },
  S05: { lights: 3, trace: 0, links: 4, field: 1, rings: 4 },
  S06: { lights: 2, trace: 0, links: 0, field: .24, rings: 1 },
}
const blackWide = [[.13,.27],[.26,.55],[.39,.13],[.88,.19],[.92,.51],[.46,.66],[.71,.10],[.82,.64]]
const whiteWide = [[.34,.28],[.82,.21],[.83,.63],[.49,.10],[.32,.60],[.46,.73],[.92,.39],[.69,.70]]
const portrait = [[.16,.29],[.23,.61],[.31,.13],[.77,.23],[.81,.57],[.44,.66],[.60,.10],[.62,.70]]
const liveStages = new Set(['S01','S02','S03','S04'])
const transitionMs = 560
const revealMs = 620
const svgNS = 'http://www.w3.org/2000/svg'
let id = 0

function put(part, attributes) {
  for (const [key, value] of Object.entries(attributes)) part.setAttribute(key, value)
}

function node(tag, attributes, parent) {
  const part = globalThis.document.createElementNS(svgNS, tag)
  put(part, attributes)
  parent.append(part)
  return part
}

const lerp = (from, to, amount) => from + (to - from) * amount
const clamp = (value) => Math.min(1, Math.max(0, value))
const smooth = (value) => value * value * (3 - 2 * value)

function mixPose(from, to, amount) {
  if (typeof to === 'number') return lerp(from, to, amount)
  if (Array.isArray(to)) return to.map((value, index) => mixPose(from[index], value, amount))
  return Object.fromEntries(Object.keys(to).map(key => [key, mixPose(from[key], to[key], amount)]))
}

function pathUntil(points, t) {
  const mix = (a,b) => [lerp(a[0],b[0],t),lerp(a[1],b[1],t)]
  const [a,b,c,d] = points
  const ab = mix(a,b), bc = mix(b,c), cd = mix(c,d)
  const abc = mix(ab,bc), bcd = mix(bc,cd)
  return [a,ab,abc,mix(abc,bcd)]
}

function geometry(tall, dark) {
  const width = tall ? 396 : 1440
  const height = tall ? 615 : 650
  const focus = tall ? [.50,.34] : [.65,.39]
  return { tall, width, height, cx:width*focus[0], cy:height*focus[1],
    layout:tall ? portrait : dark ? blackWide : whiteWide }
}

function targetPose(space, dark, stage, outcome, angle, elapsed) {
  const spec = stages[stage]
  const { width, height, cx, cy, tall, layout } = space
  const phase = stage === 'S06' ? .87 : angle
  const sway = Math.sin(phase)
  const searching = stage === 'S02' || stage === 'S03'
  const focused = stage === 'S04' || stage === 'S05'
  const reveal = stage === 'S05'
  const unfold = reveal ? 1 - (1 - clamp(elapsed / revealMs)) ** 3 : 0
  const faded = stage === 'S06' ? (outcome === 'stopped' ? .82 : outcome === 'error' ? .69 : .82) : 1
  const p0 = tall ? [-24,height*.57] : [-25,height*.61]
  const p1 = [width*(tall ? .18 : .24),height*((tall ? .50 : .76)+sway*.105)]
  const p2 = [width*(tall ? .83 : .62),height*((tall ? .49 : .25)+Math.cos(phase+.55)*.15)]
  const p3 = tall ? [width+20,height*.11] : [width+30,height*.17]
  const curve = [p0,p1,p2,p3]
  const travel = (stage === 'S02' ? .44 : .58) + .30*sway
  const bound = stage === 'S02' ? travel : 1
  const follow = dark && searching ? 1 : 0
  const radius = tall ? .73 : 1
  const [jx,jy] = dark && stage === 'S02' ? pathUntil(curve,travel)[3] : [cx,cy]

  const points = layout.map(([fx,fy], index) => {
    const breath = Math.sin(phase + index*.74)
    let distance = 1
    if (!dark && stage === 'S02') distance = .96 + .13*breath
    if (!dark && focused) distance = stage === 'S04' ? .75 : .66
    const drift = stage === 'S03' ? (dark ? .020 : .009) : 0
    const x = lerp(cx,fx*width,distance) + Math.cos(phase+index*.9)*width*drift
    const y = lerp(cy,fy*height,distance) + Math.sin(phase+index*.7)*height*drift*1.35
    const visible = index < spec.lights
    const strength = visible ? (.74+.22*breath)*faded : 0
    const marked = stage === 'S03' && index%2 === 0 && visible
    const links = reveal && dark ? 0 : spec.links
    const growth = stage === 'S02' ? .43+.14*breath : stage === 'S03' ? .76+.20*breath : .94
    return { origin:[x,y], size:dark ? (index%3 === 0 ? 3.7 : 2.2) : (index%3 === 0 ? 4.4 : 3),
      strength, outer:[9+breath*2,marked ? strength*.5 : 0],
      end:[lerp(x,jx,growth),lerp(y,jy,growth)],
      trail:index < links ? strength*(dark ? .54 : .92) : 0 }
  })

  const rings = Array.from({length:dark ? 4 : 2}, (_,index) => {
    const r = (focused ? (tall ? 46 : 67) : searching ? (tall ? 36 : 51) : 17)+index*(focused ? 28 : 18)
    const scale = reveal ? .82+.22*unfold : 1
    const alpha = reveal ? (dark ? .54-.095*index : .43-.072*index)
      : dark ? .34 : stage === 'S01' ? .07 : .43
    const ringCount = !dark && reveal ? 1 : spec.rings
    const show = index < ringCount ? alpha*faded : 0
    const dashed = !dark && stage === 'S03' && index === 1
    return { size:[(r+sway*(index+3))*scale,(r+sway*3)*scale],
      solid:dashed ? 0 : show, dashed:dashed ? show : 0 }
  })

  const layers = dark ? [] : Array.from({length:3}, (_,index) => {
    const w = (144+index*7)*radius, h = (95+index*4)*radius
    const drift = (index-1)*(42-13*unfold)*radius
    return [cx-w/2+drift,cy-h/2+drift*.43,w,h,reveal ? .09+.035*index : 0,reveal ? .25+.14*index : 0]
  })

  return {
    curve, travel, bound, follow, trace:spec.trace, points, rings, layers,
    field:[(tall ? (dark ? .88 : .53) : .53)*width*spec.field*(reveal ? .76+.24*unfold : 1),
      height*(focused ? .56 : .51)*spec.field,
      dark ? (.86+sway*.14)*faded : (focused ? .95 : .58)*faded],
    glow:[dark ? (focused ? 75+24*unfold : 49+sway*9) : 7,
      dark ? (focused ? .85 : .93)*faded : (focused ? .15 : .65)*faded],
    light:[stage === 'S01' ? 3.5 : reveal && dark ? 4.4 : focused ? 4.7 : 4,
      focused ? .94 : .95*faded],
    bracket:[112*radius,83*radius,21*radius,dark && stage === 'S04' ? .69+sway*.14 : 0],
  }
}

export function mountSearchScene(host, theme) {
  const dark = theme === 'black'
  const scope = 'motor-' + (++id)
  const focusColor = dark ? '#eff8ee' : '#252c27'
  const clueColor = dark ? '#e4f2e7' : '#48554c'
  const media = globalThis.matchMedia('(max-width: 680px)')
  let space = geometry(media.matches,dark)
  let target
  let current
  let transitionFrom = null
  let elapsed = 0
  let angle = .5
  let frame = 0
  let lastTick = null
  let sinceDraw = 0
  let playing = false
  let disposed = false
  let outro = null

  const svg = node('svg',{class:'cinema-art','aria-hidden':'true',preserveAspectRatio:'xMidYMid slice'},host)
  const defs = node('defs',{},svg)
  function gradient(name, stops, type = 'radialGradient') {
    const grad = node(type,{id:scope+name},defs)
    for (const [offset,color,opacity] of stops) node('stop',{offset,'stop-color':color,'stop-opacity':opacity},grad)
    return 'url(#'+scope+name+')'
  }
  const fieldPaint = gradient('field',dark
    ? [[0,'#e9ffee',.40],[.14,'#c8edda',.26],[.39,'#a5ceb6',.14],[.69,'#78a68b',.045],[1,'#426e55',0]]
    : [[0,'#637867',.13],[.34,'#738771',.055],[1,'#afbaab',0]])
  const glowPaint = gradient('glow',[[0,'#ffffff',.99],[.15,'#efffef',.91],[.43,'#d6f8df',.24],[1,'#b4e6ca',0]])
  const tracePaint = gradient('trace',[[0,'#b4d3bd',.04],[.24,'#e8f8ed',.5],[.57,'#f5fff7',.9],[.79,'#c4e6cf',.46],[1,'#c9ecce',.1]],'linearGradient')
  const field = node('ellipse',{fill:fieldPaint},svg)
  const network = node('g',{},svg)
  const marks = blackWide.map((_,index) => ({
    trail:node('path',{fill:'none',stroke:clueColor,'stroke-width':dark ? 1 : 1.05,
      'stroke-linecap':'round','stroke-dasharray':dark ? '1 7' : '2 5','data-motion-trail':index},network),
    outer:node('circle',{fill:'none',stroke:clueColor,'stroke-width':.8},network),
    dot:node('circle',{fill:clueColor,'data-motion-point':index},network),
  }))
  const trace = dark ? node('g',{'stroke-linecap':'round','data-motion-trace':''},svg) : null
  const path = dark ? node('path',{id:scope+'curve',fill:'none','data-motion-curve':''},defs) : null
  if (trace) {
    for (const [width,opacity] of [[17,.052],[7,.16],[1.75,1]]) {
      node('use',{href:'#'+scope+'curve',stroke:tracePaint,'stroke-width':width,opacity},trace)
    }
  }

  const ringStyle = {fill:'none',stroke:clueColor,'stroke-width':.8}
  const rings = Array.from({length:dark ? 4 : 2}, (_,index)=>({
    solid:node('ellipse',{...ringStyle,'data-brand-effect':dark ? 'reveal-ring' : 'focus-ring'},svg),
    dashed:!dark && index === 1 ? node('ellipse',{...ringStyle,'stroke-dasharray':'2 5'},svg) : null,
  }))
  const bracket = dark ? node('path',{fill:'none',stroke:focusColor,'stroke-width':1.7,'data-brand-effect':'focus-brackets'},svg) : null
  const layers = dark ? [] : Array.from({length:3},()=>node('rect',{
    fill:'#d9e1d9',stroke:clueColor,'stroke-width':1.05,rx:7,'data-brand-effect':'reveal-layer',
  },svg))
  const glow = node('circle',{fill:dark ? glowPaint : '#fff'},svg)
  const center = node('circle',{fill:focusColor,'data-motion-center':''},svg)

  function paint(pose) {
    const {cx,cy} = space
    const [beamX,beamY] = pathUntil(pose.curve,pose.travel)[3]
    const x = lerp(cx,beamX,pose.follow), y = lerp(cy,beamY,pose.follow)
    const [rx,ry,opacity] = pose.field
    put(field,{cx:x,cy:y,rx,ry,opacity})
    if (trace) {
      const visiblePath = pathUntil(pose.curve,pose.bound)
      put(path,{d:'M'+visiblePath[0]+' C'+visiblePath.slice(1).join(' ')})
      put(trace,{opacity:pose.trace})
    }

    marks.forEach(({dot,outer,trail},index)=>{
      const point = pose.points[index]
      const [x,y] = point.origin, [ex,ey] = point.end
      put(dot,{cx:x,cy:y,r:point.size,opacity:point.strength})
      put(outer,{cx:x,cy:y,r:point.outer[0],opacity:point.outer[1]})
      const bridge = dark ? ' Q '+lerp(x,ex,.62)+' '+(lerp(y,ey,.55)-13)+' ' : ' L '
      put(trail,{d:'M'+x+' '+y+bridge+ex+' '+ey,opacity:point.trail})
    })
    rings.forEach(({solid,dashed},index)=>{
      const ring = pose.rings[index]
      const radii = {cx,cy,rx:ring.size[0],ry:ring.size[1]}
      put(solid,{...radii,opacity:ring.solid})
      if (dashed) put(dashed,{...radii,opacity:ring.dashed})
    })
    if (bracket) {
      const [dx,dy,edge,opacity] = pose.bracket
      const d = [[-1,-1],[1,-1],[-1,1],[1,1]].map(([sx,sy])=>{
        const x=cx+sx*dx, y=cy+sy*dy
        return 'M '+(x-sx*edge)+' '+y+' H '+x+' V '+(y-sy*edge)
      }).join(' ')
      put(bracket,{d,opacity})
    }
    layers.forEach((layer,index)=>{
      const [x,y,width,height,fill,stroke] = pose.layers[index]
      put(layer,{x,y,width,height,'fill-opacity':fill,'stroke-opacity':stroke})
    })
    put(glow,{cx:x,cy:y,r:pose.glow[0],opacity:pose.glow[1]})
    put(center,{cx:x,cy:y,r:pose.light[0],opacity:pose.light[1]})
    current = pose
  }

  function draw() {
    const destination = targetPose(space,dark,target.stage,target.outcome,angle,elapsed)
    if (transitionFrom && elapsed < transitionMs) {
      paint(mixPose(transitionFrom,destination,smooth(clamp(elapsed/transitionMs))))
    } else {
      transitionFrom = null
      paint(destination)
    }
  }

  function canPlay() {
    return playing && !disposed && !globalThis.document.hidden && host.isConnected && (
      outro ? outro.elapsed < outro.duration : (transitionFrom !== null || liveStages.has(target.stage) || (target.stage === 'S05' && elapsed < revealMs))
    )
  }

  function refresh() {
    if (canPlay()) {
      if (!frame) frame=globalThis.requestAnimationFrame(tick)
    } else {
      if (frame) globalThis.cancelAnimationFrame(frame)
      frame = 0
      lastTick = null
      sinceDraw = 0
    }
  }

  function tick(now) {
    frame = 0
    if (!canPlay()) { refresh(); return }
    const delta = lastTick === null ? 0 : Math.min(50,now-lastTick)
    lastTick = now
    sinceDraw += delta
    if (outro) {
      outro.elapsed += delta
      const progress = clamp(outro.elapsed / outro.duration)
      if (sinceDraw >= 30 || progress === 1) {
        const drift = .22 * (1 - (1-progress) ** 2)
        const pose = targetPose(space,dark,target.stage,target.outcome,angle+drift,elapsed+outro.elapsed*.2)
        paint(mixPose(outro.from,pose,smooth(progress)*.42))
        svg.setAttribute('opacity',1-.5*smooth(progress))
        sinceDraw = 0
      }
      refresh()
      return
    }
    elapsed += delta
    angle += delta * (target.stage === 'S01' ? .0023 : .00145)
    const ending = !liveStages.has(target.stage) && elapsed >= (target.stage === 'S05' ? revealMs : transitionMs)
    if (sinceDraw >= 30 || ending) {
      draw()
      sinceDraw = 0
    }
    refresh()
  }

  function resize() {
    space = geometry(media.matches,dark)
    put(svg,{viewBox:'0 0 '+space.width+' '+space.height})
    transitionFrom = null
    if (target && !outro) draw()
    refresh()
  }

  function setViewing(stage,outcome,enabled,reduced) {
    const changed = !target || target.stage !== stage || target.outcome !== outcome || !!outro
    if (outro) {
      outro = null
      svg.removeAttribute('opacity')
    }
    if (changed) {
      if (current && !reduced) {
        transitionFrom = current
      }
      target = {stage,outcome}
      elapsed = 0
      sinceDraw = 0
    }
    if (reduced || !current) {
      transitionFrom = null
      if (reduced || stage === 'S05') elapsed = stage === 'S05' ? revealMs : transitionMs
      draw()
    }
    playing = enabled && !reduced
    refresh()
  }

  function beginExit(duration,enabled) {
    if (!current) return
    if (!outro) outro = {from:current,elapsed:0,duration}
    playing = enabled
    refresh()
  }

  // The viewport profile can change on resize. Phase changes never touch the viewBox or screen position.
  resize()
  media.addEventListener('change',resize)
  globalThis.document.addEventListener('visibilitychange',refresh)
  return {
    setViewing,
    beginExit,
    destroy() {
      disposed = true
      refresh()
      globalThis.document.removeEventListener('visibilitychange',refresh)
      media.removeEventListener('change',resize)
      svg.remove()
    },
  }
}
