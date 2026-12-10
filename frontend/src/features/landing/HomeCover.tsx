import { useEffect, type ReactNode } from 'react'
import type { Theme } from '../../components/ThemeToggle'
import HomeVisual, { type HomeMotionControls } from './HomeVisual'
import { ArrowRight, Images } from 'lucide-react'
import { Link } from 'react-router-dom'
import { gallerySearchExampleImage, lostSearchExampleImage } from '../search/SearchExample'
import { homeKeyCopies, type HomeKeyCopy } from './home-key-copies'
import '../../styles/home-cover.css'

const copyLayoutSamples = [...homeKeyCopies.black, ...homeKeyCopies.white]

function preloadExample(src: string) {
  const image = new Image()
  image.fetchPriority = 'low'
  image.src = src
  void image.decode().catch(() => { /* The example image loads normally on its page. */ })
}

export default function HomeCover({ keyCopy, theme, homeMotion, galleryConnected, discovery }: {
  keyCopy: HomeKeyCopy
  theme: Theme
  homeMotion: HomeMotionControls
  galleryConnected: boolean
  discovery?: ReactNode
}) {
  useEffect(() => preloadExample(lostSearchExampleImage), [])

  useEffect(() => {
    if (galleryConnected) preloadExample(gallerySearchExampleImage)
  }, [galleryConnected])

  return (
    <main id="main-content" className="home-cover">
      <div className="home-cover__inner">
        <section className="home-cover__intro" aria-labelledby="home-cover-title">
          <div className="home-cover__headline">
            <h1 id="home-cover-title" data-copy-id={keyCopy.id}>{keyCopy.lines.join('\n')}</h1>
            {copyLayoutSamples.map(copy => <span key={copy.id} aria-hidden="true">{copy.lines.join('\n')}</span>)}
          </div>
          <p>
            전국의 공개 습득물도 내 갤러리 사진도<br />
            기억나는 특징을 적거나 사진을 넣어 찾아보세요.
          </p>
          <nav className="home-cover__actions" aria-label="검색 시작">
            <Link to="/lost-found" className="button button--primary">
              분실물 찾기<ArrowRight size={17} aria-hidden="true" />
            </Link>
            <Link to="/gallery" className="button button--secondary">
              <Images size={17} aria-hidden="true" />갤러리에서 사진 찾기
            </Link>
          </nav>
        </section>
        <div className="home-cover__visual">
          {discovery ?? <HomeVisual theme={theme} controls={homeMotion} />}
        </div>
      </div>
    </main>
  )
}
