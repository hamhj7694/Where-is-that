import { useLayoutEffect, useState } from 'react'
import { Link, Route, Routes, useLocation } from 'react-router-dom'
import type { GallerySource, SearchDraft } from '../search/model'
import type { LostReferenceRun } from '../search/lost-reference-run'
import type { GalleryImportHandler } from '../search/useGalleryImport'
import type { GalleryAssistantState } from '../search/gallery-search-model'
import { createGallerySearchSession } from '../search/gallery-search-session'
import type { BrowserScope } from '../auth/browser-scope'
import { findSearchRecord, resolveGalleryAssistant, resolveLostAssistant, type GalleryRankSnapshot, type SearchRecord } from '../search/history'
import HistoryPage from './HistoryPage'
import RecentViews from '../discovery/RecentViews'
import { discoveryFlags } from '../discovery/flags'
import PersonalDiscoverySettings from '../discovery/PersonalDiscovery'
import { GalleryPhoto, GalleryResults } from './GalleryPages'
import GallerySearchResults, { type GallerySearchActions } from './GallerySearchResults'
import { FoundDetail, LostResults } from './LostFoundPages'
import DirectSearchPage from './DirectSearchPage'
import type { LostSearchActions } from './LostSearchResults'
import { readFoundRegionLookup } from '../search/lost-result-model'
import { ValuableDetail, ValuableEditor, ValuablesList, type ValuableProps } from './ValuablesPages'
import { AccountPage, FindAccountPage, InfoPage, LoginPage, PreviewIndex, SettingsPage, SignupPage } from './AccountPages'
import KakaoCallbackPage from '../auth/KakaoCallbackPage'
import { useAuth } from '../auth/AuthContext'
import { EmptyState, PageHeading } from './components'

interface Props extends ValuableProps {
  gallery: GallerySource | null
  galleryReady: boolean
  historyReady: boolean
  authReady: boolean
  accountLoading: boolean
  accountLoadError: string
  onRetryAccountLoad: () => void
  drafts: { gallery: SearchDraft; lost: SearchDraft }
  records: SearchRecord[]
  autoRankRecordId: string | null
  galleryRankSeed: number
  galleryScope: BrowserScope | null
  onSaveGalleryResult: (id: string, snapshot: GalleryRankSnapshot) => void
  onConsumeAiRankConsent: (recordId: string) => void
  onDeleteRecord: (id: string) => void
  onEditRecord: (record: SearchRecord) => void
  onAssistantChange: (id: string, patch: Partial<GalleryAssistantState>) => void
  onRefineRecord: (parent: SearchRecord, assistant: GalleryAssistantState) => void
  onCommitGallerySearch: (id: string | null, draft: SearchDraft) => void
  onCommitLostSearch: (id: string | null, draft: SearchDraft, autoRankConsent?: boolean) => void
  lostReference: LostReferenceRun | null
  lostResultPhotos: (Pick<SearchDraft, 'photos' | 'photoViews'> & { recordId: string }) | null
  onUsePublicClues: (query: string) => void
  onOpenGallery: () => void
  onAddGallery: GalleryImportHandler
  onDisconnect: () => void
  onLogout: () => void
}

export default function WorkspaceRouter(props: Props) {
  const { pathname, search } = useLocation()
  const { sessionIssue, refreshSession } = useAuth()
  const [gallerySearchSession] = useState(createGallerySearchSession)
  const params = new URLSearchParams(search)
  const recordId = params.get('record')
  const browse = params.get('view') === 'all' && !recordId
  const inGallerySearch = !browse && (pathname === '/gallery/results' || pathname.startsWith('/gallery/results/') || pathname.startsWith('/gallery/photo/'))
  useLayoutEffect(() => () => gallerySearchSession.clearScope(), [gallerySearchSession])
  useLayoutEffect(() => {
    gallerySearchSession.retainWhile(!!props.galleryScope && inGallerySearch, recordId)
  }, [gallerySearchSession, props.galleryScope, inGallerySearch, recordId])
  const isValuables = pathname === '/valuables' || pathname.startsWith('/valuables/')
  if (isValuables || pathname === '/account') {
    const title = isValuables ? '소중한 물건 사진 보관함' : '내 계정'
    if (!props.authReady) {
      return <WorkspaceDataLoading pathname={pathname} status="로그인 상태를 확인하고 있어요." placeholderCount={0} />
    }
    if (!props.session && sessionIssue) {
      const expired = sessionIssue === 'expired'
      return <main id="main-content" className="content-workspace"><PageHeading title={title} /><EmptyState error
        title={expired ? '로그인 시간이 만료됐어요' : '로그인 상태를 확인하지 못했어요'}
        description={expired ? '다시 로그인하면 계정에 등록한 사진을 볼 수 있어요.' : '서버에 연결할 수 있는지 확인한 뒤 다시 시도해 주세요.'}>
        {expired ? <Link className="button button--primary" to={'/auth/login?returnTo=' + encodeURIComponent(pathname + search)}>다시 로그인</Link>
          : <button type="button" className="button button--secondary" onClick={() => { void refreshSession() }}>로그인 상태 다시 확인</button>}
      </EmptyState></main>
    }
    if (props.session && props.accountLoadError) {
      return <main id="main-content" className="content-workspace"><PageHeading title={title} /><EmptyState error title="계정에 저장된 내용을 불러오지 못했어요" description={props.accountLoadError}>
        <div className="button-row"><button type="button" className="button button--secondary" disabled={props.accountLoading} onClick={props.onRetryAccountLoad}>{props.accountLoading ? '불러오는 중…' : '다시 불러오기'}</button><button type="button" className="button button--secondary" onClick={props.onLogout}>로그아웃</button></div>
      </EmptyState></main>
    }
    if (props.accountLoading) {
      return <WorkspaceDataLoading pathname={pathname} onLogout={props.onLogout} status="계정에 저장된 내용을 불러오고 있어요." placeholderCount={props.items.length} />
    }
  }
  const mode = pathname.startsWith('/lost-found') ? 'lost' : 'gallery'
  const record = findSearchRecord(props.records, recordId, mode)
  const needsRecord = !!recordId && (pathname.startsWith('/gallery/') || pathname.startsWith('/lost-found/'))
  if (!props.historyReady && (pathname === '/history' || (needsRecord && !record))) {
    return <main id="main-content" className="content-workspace"><p role="status">검색 기록을 불러오고 있어요.</p></main>
  }
  if (needsRecord && !record) {
    return <main id="main-content" className="content-workspace"><PageHeading title="기록을 다시 확인해 주세요" /><EmptyState title="이 검색 기록이 없어요" description="이 브라우저의 같은 계정 또는 비로그인 상태에서 저장한 검색을 찾은 기록에서 열 수 있어요."><Link to="/history" className="button button--primary">찾은 기록으로</Link></EmptyState></main>
  }
  if (!record && !props.galleryReady && pathname.startsWith('/gallery/')) {
    return <main id="main-content" className="content-workspace"><p role="status">연결한 갤러리를 불러오고 있어요.</p></main>
  }
  const onEdit = record ? () => props.onEditRecord(record) : undefined
  const gallery = { gallery: record ? record.gallery : props.gallery, draft: record?.draft ?? props.drafts.gallery, onOpenGallery: props.onOpenGallery, onTransfer: props.onTransfer, onEdit, fromHistory: !!record }
  const resolvedAssistant = record?.mode === 'gallery' ? resolveGalleryAssistant(props.records, record) : undefined
  const galleryActions: GallerySearchActions = {
    assistant: resolvedAssistant?.assistant,
    onAssistantChange: record?.mode === 'gallery' ? patch => props.onAssistantChange(record.id, patch) : undefined,
    onRefine: record?.mode === 'gallery' ? assistant => props.onRefineRecord(record, assistant) : undefined,
    onCommitSearch: draft => props.onCommitGallerySearch(record?.mode === 'gallery' ? record.id : null, draft),
    rankSeed: props.galleryRankSeed,
    galleryScope: props.galleryScope,
    gallerySearchSession,
    galleryResult: record?.galleryResult,
    onSaveGalleryResult: record?.mode === 'gallery' ? snapshot => props.onSaveGalleryResult(record.id, snapshot) : undefined,
  }
  const lostKey = (record?.id ?? 'lost-draft') + ':' + readFoundRegionLookup(params)
  const lost = { draft: record?.draft ?? props.drafts.lost, onEdit, fromHistory: !!record }
  const lostActions: LostSearchActions = {
    referenceRun: props.lostReference?.recordId === record?.id ? props.lostReference : null,
    referencePhotos: props.lostResultPhotos?.recordId === record?.id ? props.lostResultPhotos : null,
    autoRankContext: !!record && props.autoRankRecordId === record.id,
    onConsumeAutoRankConsent: () => { if (record) props.onConsumeAiRankConsent(record.id) },
    assistant: record?.mode === 'lost' ? resolveLostAssistant(props.records, record).assistant : undefined,
    onAssistantChange: record?.mode === 'lost' ? patch => props.onAssistantChange(record.id, patch) : undefined,
    onRefine: record?.mode === 'lost' ? assistant => props.onRefineRecord(record, assistant) : undefined,
    onCommitSearch: (draft, autoRankConsent) => props.onCommitLostSearch(record?.mode === 'lost' ? record.id : null, draft, autoRankConsent),
  }
  return <Routes>
    <Route path="/direct-search" element={<DirectSearchPage />} />
    {discoveryFlags.recentViews && <Route path="/recent" element={<RecentViews records={props.records} items={props.items} gallery={props.gallery} ready={props.historyReady && props.galleryReady} />} />}
    <Route path="/history" element={<HistoryPage records={props.records} onDeleteRecord={props.onDeleteRecord} session={props.session} />} />
    <Route path="/gallery/results" element={browse ? <GalleryResults {...gallery} onAddGallery={props.onAddGallery} /> : <GallerySearchResults key={record?.id ?? 'gallery-draft'} {...gallery} {...galleryActions} />} />
    <Route path="/gallery/results/combined" element={<GallerySearchResults key={record?.id ?? 'gallery-draft'} {...gallery} {...galleryActions} channel="combined" />} />
    <Route path="/gallery/results/image" element={<GallerySearchResults key={record?.id ?? 'gallery-draft'} {...gallery} {...galleryActions} channel="image" />} />
    <Route path="/gallery/results/context" element={<GallerySearchResults key={record?.id ?? 'gallery-draft'} {...gallery} {...galleryActions} channel="context" />} />
    <Route path="/gallery/photo/:localId" element={<GalleryPhoto key={pathname} {...gallery} />} />
    <Route path="/gallery/photo/:localId/transfer" element={<GalleryPhoto key={pathname} {...gallery} />} />
    <Route path="/lost-found/results" element={<LostResults key={lostKey} {...lost} {...lostActions} />} />
    <Route path="/lost-found/results/combined" element={<LostResults key={lostKey} {...lost} {...lostActions} channel="combined" />} />
    <Route path="/lost-found/results/image" element={<LostResults key={lostKey} {...lost} {...lostActions} channel="image" />} />
    <Route path="/lost-found/results/context" element={<LostResults key={lostKey} {...lost} {...lostActions} channel="context" />} />
    <Route path="/lost-found/item/:source/:id" element={<FoundDetail key={pathname} onUsePublicClues={discoveryFlags.detailClues ? props.onUsePublicClues : undefined} />} />
    <Route path="/valuables" element={<ValuablesList {...props} />} />
    <Route path="/valuables/new" element={<ValuableEditor {...props} />} />
    <Route path="/valuables/:id" element={<ValuableDetail key={pathname} {...props} />} />
    <Route path="/valuables/:id/edit" element={<ValuableEditor {...props} />} />
    <Route path="/auth/login" element={<LoginPage {...props} />} />
    <Route path="/auth/signup" element={<SignupPage />} />
    <Route path="/auth/find" element={<FindAccountPage mode={new URLSearchParams(search).get('mode') === 'password' ? 'password' : 'email'} />} />
    <Route path="/auth/kakao/callback" element={<KakaoCallbackPage />} />
    <Route path="/account" element={<AccountPage {...props} />} />
    <Route path="/settings" element={<SettingsPage {...props} extras={discoveryFlags.publicFeed && discoveryFlags.personal ? <PersonalDiscoverySettings records={props.records} items={props.items} /> : undefined} />} />
    <Route path="/privacy" element={<InfoPage page="privacy" />} />
    <Route path="/about" element={<InfoPage page="about" />} />
    <Route path="/preview" element={<PreviewIndex />} />
    <Route path="*" element={<main id="main-content" className="content-workspace"><PageHeading title="페이지를 찾을 수 없어요" /><EmptyState title="검색에서 다시 시작해 주세요"><Link to="/" className="button button--primary">검색으로</Link></EmptyState></main>} />
  </Routes>
}

function WorkspaceDataLoading({ pathname, onLogout, status, placeholderCount }: { pathname: string; onLogout?: () => void; status: string; placeholderCount: number }) {
  const account = pathname === '/account'
  const isList = pathname === '/valuables'
  const isEditor = pathname.endsWith('/new') || pathname.endsWith('/edit')
  const isDetail = !account && !isList && !isEditor
  const valuableId = pathname.endsWith('/new') ? undefined : pathname.split('/')[2]
  const title = account ? '내 계정' : pathname.endsWith('/new') ? '소중한 물건 남기기' : pathname.endsWith('/edit') ? '물건 수정' : isList ? '소중한 물건 사진 보관함' : '물건 상세'
  return <main id="main-content" className={'content-workspace ' + (account ? 'account-workspace ' : '') + 'workspace-loading ' + (account ? 'workspace-loading--account' : isList ? 'workspace-loading--valuables' : isEditor ? 'workspace-loading--editor' : 'workspace-loading--detail')} aria-busy="true">
    <PageHeading title={title} description={isList ? '소중한 물건을 잃어버리기 전에 사진을 미리 등록해 보세요!' : undefined}
      back={isEditor ? { to: valuableId ? '/valuables/' + valuableId : '/valuables', label: valuableId ? '수정 취소' : '목록으로' } : isDetail ? { to: '/valuables', label: '목록으로' } : undefined}
      action={isList ? <Link className="button button--primary" to="/valuables/new">물건 추가</Link> : isDetail && valuableId ? <span className="detail-loading__bookmark-slot" aria-hidden="true" /> : undefined} />
    <p className="visually-hidden" role="status">{status}</p>
    {isList ? <>
      <div className="workspace-loading__notice" aria-hidden="true"><i /></div>
      <div className="workspace-loading__tools" aria-hidden="true"><i /><i /></div>
      <div className="item-grid workspace-loading__cards" aria-hidden="true">{placeholderCount > 0
        ? Array.from({ length: placeholderCount }, (_, index) => <div className="valuable-card workspace-loading__valuable" key={index}><i /><span /><span /></div>)
        : <div className="workspace-loading__empty"><i /><i /></div>}</div>
    </> : account ? <>
      <div className="workspace-loading__notice" aria-hidden="true"><i /></div>
      <section className="settings-group workspace-loading__profile" aria-hidden="true"><h2>프로필</h2><div className="account-profile"><div className="account-profile__media"><div className="workspace-loading__avatar" /><div className="account-profile__media-actions"><i /><i /><i /></div></div><div className="account-profile__fields"><i /><i /><i /><i /></div></div></section>
      <section className="settings-group workspace-loading__group" aria-hidden="true"><h2>계정 정보</h2>{Array.from({ length: 4 }, (_, index) => <div className="workspace-loading__row" key={index}><i /><i /></div>)}</section>
      <section className="settings-group workspace-loading__group" aria-hidden="true"><h2>사진 등록해 두기</h2><div className="workspace-loading__row"><i /><i /></div></section>
      <section className="settings-group workspace-loading__group"><h2>계정</h2><div className="settings-row"><div className="workspace-loading__account-copy" aria-hidden="true"><i /><i /></div>{onLogout
        ? <button type="button" className="button button--secondary" onClick={onLogout}>로그아웃</button>
        : <span className="detail-loading__bookmark-slot" aria-hidden="true" />}</div></section>
      <section className="danger-zone workspace-loading__danger" aria-hidden="true"><h2>위험 구역</h2><div className="workspace-loading__row"><i /><i /></div><i /><i /><i /></section>
    </> : isEditor ? <>
      <div className="workspace-loading__notice" aria-hidden="true"><i /></div>
      <div className="form-layout workspace-loading__form" aria-hidden="true">
        <section className="workspace-loading__form-photos"><div className="section-heading"><i /><i /></div><div className="workspace-loading__form-photo"><i /></div><div className="workspace-loading__thumbs"><i /><i /><i /></div></section>
        <div className="valuable-form-fields workspace-loading__form-fields"><div><i /><i /></div><div className="workspace-loading__paired"><div><i /><i /></div><div><i /><i /></div></div><div><i /><i /></div><div className="workspace-loading__form-note"><i /><i /></div><div className="workspace-loading__form-actions"><i /><i /></div></div>
      </div>
    </> : <>
      <div className="workspace-loading__notice" aria-hidden="true"><i /></div>
      <div className="detail-layout workspace-loading__detail" aria-hidden="true"><div><div className="detail-photo"><i /></div><div className="workspace-loading__thumbs"><i /><i /><i /></div></div><div className="workspace-loading__detail-facts">{Array.from({ length: 6 }, (_, index) => <div className="workspace-loading__row" key={index}><i /><i /></div>)}<div className="workspace-loading__form-note"><i /><i /><i /></div><div className="workspace-loading__form-actions"><i /><i /></div></div></div>
    </>}
  </main>
}
