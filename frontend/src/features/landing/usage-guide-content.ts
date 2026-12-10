import { Bookmark, Camera, Images, Search, SlidersHorizontal, type LucideIcon } from 'lucide-react'
import type { MapLocation } from '../workspace/KakaoMapPanel'
import lostInput from './guide-shots/lost-input.jpg'
import lostResultRow from './guide-shots/lost-result-row.jpg'
import galleryInput from './guide-shots/gallery-composer.jpg'
import galleryPicker from './guide-shots/gallery-connect.jpg'
import valuablesLogin from './guide-shots/valuables-login.jpg'
import valuablesPick from './guide-shots/valuables-pick.jpg'
import valuablesRegister from './guide-shots/valuables-register.jpg'
import valuablesTransferAction from './guide-shots/valuables-transfer-action.jpg'
import valuablesTransfer from './guide-shots/valuables-transfer.jpg'
import historyFound from './guide-shots/history-search.jpg'
import historyBookmarks from './guide-shots/history-saved.jpg'
import directSearch from './guide-shots/direct-search.jpg'
import directFilters from './guide-shots/direct-filters.jpg'
import homeDesktop from './guide-shots/home-desktop.jpg'
import homeSearchWhite from './guide-shots/home-search-white.png'
import homeSearchBlack from './guide-shots/home-search-black.png'

type CaptureFrame = {
  src: string
  focus?: readonly [left: number, top: number, width: number, height: number]
}

export type GuideCapture = CaptureFrame & { alt: string; black?: CaptureFrame }

type GuideStep = {
  title: string
  instruction: string
  clues?: readonly { label: string; examples: string }[]
  example?: string
  capture?: GuideCapture
  walkthrough?: readonly { caption: string; capture: GuideCapture }[]
  mapExample?: MapLocation
  note?: string
}

type GuideTopic = {
  id: string
  label: string
  icon: LucideIcon
  steps: GuideStep[]
}

const topics = {
  lost: {
    id: 'lost', label: '분실물 찾기', icon: Search,
    steps: [
      {
        title: '홈에서 분실물 찾기 열기',
        instruction: '홈의 소개 문구 아래에 있는 ‘분실물 찾기’ 버튼을 누르세요.',
        capture: {
          src: homeSearchWhite, alt: 'PC 홈 화면 왼쪽, 소개 문구 아래의 분실물 찾기 버튼 강조', focus: [3.09, 65.12, 17.86, 12.09],
          black: { src: homeSearchBlack, focus: [2.21, 64.81, 17.54, 12.04] },
        },
      },
      {
        title: '기억나는 단서 적기',
        instruction: '아래에서 기억나는 단서를 골라 ‘기억나는 특징’ 칸에 적어 보세요.',
        clues: [
          { label: '언제·어디서', examples: '어제 저녁, 일주일 전, 신림역 근처, 버스 안' },
          { label: '물건의 생김새', examples: '물건 종류, 색상, 모양, 크기, 재질, 무늬, 캐릭터 그림, 장식이나 흠집' },
          { label: '적힌 글자와 이름', examples: '브랜드나 제품명, 책 제목, 카드나 신분증에 적힌 이름' },
        ],
        example: '어제 버스에서 주황색 끈이 달린 남색 우산을 잃어버렸어요.',
        capture: { src: lostInput, alt: '분실물 검색 화면에서 기억나는 특징 입력칸 강조', focus: [3.85, 22.25, 92.51, 40] },
      },
      {
        title: '물건 사진이 있다면 추가하기',
        instruction: '‘참고 사진 추가’를 누르고 물건 전체나 작은 특징이 잘 보이는 사진을 골라 ‘참고 사진 사용’을 누르세요. 사진만으로도, 글과 함께도 검색할 수 있어요.',
        capture: { src: lostInput, alt: '분실물 입력칸 아래 왼쪽의 참고 사진 추가 버튼 강조', focus: [2.74, 74.45, 17.44, 19.2] },
      },
      {
        title: '비슷한 물건 찾기',
        instruction: '오른쪽 검색 버튼을 누르면 전국 공개 습득물을 찾아봐요. 글과 사진을 함께 넣으면 버튼이 ‘글과 사진으로 찾기’로 바뀌어요.',
        capture: { src: lostInput, alt: '분실물 입력칸 아래 오른쪽의 비슷한 물건 찾기 버튼 강조', focus: [75.38, 74.45, 22.09, 19.2] },
      },
      {
        title: '보관 장소 확인하기',
        instruction: '검색 결과에서 내 물건과 닮은 카드를 누르세요. 열린 상세 화면을 아래로 내려 ‘보관 장소 지도와 길안내’에서 주소와 연락처를 확인하세요.',
        walkthrough: [
          {
            caption: '1. 결과 카드 누르기 (예시)',
            capture: { src: lostResultRow, alt: '한 줄로 놓인 예시 결과 카드 네 장 중 첫 번째 남색 접이식 우산 카드 강조', focus: [0.72, 2.12, 23.91, 95.81] },
          },
        ],
        mapExample: {
          title: '보관 장소 예시',
          custodyName: '서울남대문경찰서',
          tel: '02-2096-8572',
          location: { status: 'verified', address: '서울 중구 한강대로 410', latitude: 37.5547768, longitude: 126.973495 },
        },
        note: '지도가 표시되면 위치와 길안내를 볼 수 있어요. 방문 전에는 보관기관에 관리번호나 습득일시를 알려주고 보관 여부를 확인해 보세요.',
      },
    ],
  },
  gallery: {
    id: 'gallery', label: '갤러리 검색', icon: Images,
    steps: [
      {
        title: '홈에서 갤러리 검색 열기',
        instruction: '홈의 소개 문구 아래에서 ‘갤러리에서 사진 찾기’ 버튼을 누르세요.',
        capture: {
          src: homeSearchWhite, alt: 'PC 홈 화면 왼쪽, 소개 문구 아래의 갤러리에서 사진 찾기 버튼 강조', focus: [22.36, 65.12, 25.04, 12.09],
          black: { src: homeSearchBlack, focus: [21.13, 64.81, 24.59, 12.04] },
        },
      },
      {
        title: '찾을 사진 모음 고르기',
        instruction: '사진을 낱장으로 고르려면 ‘사진 여러 장 선택’을, 폴더째 찾으려면 ‘사진 폴더 연결’을 누르세요. 폴더를 고르면 하위 폴더까지 포함돼요.',
        capture: { src: galleryPicker, alt: '현재 갤러리의 사진 연결 화면에서 사진 여러 장 선택과 사진 폴더 연결 버튼 강조', focus: [5, 56.1, 90, 23] },
        note: '선택한 사진의 원본은 이 기기에 남아요.',
      },
      {
        title: '사진 속 물건이나 풍경 묘사하기',
        instruction: '‘기억나는 내용’ 칸에 사진을 봤을 때 알아볼 수 있는 단서를 적어 보세요.',
        clues: [
          { label: '물건과 생김새', examples: '검정 가죽 지갑, 금색 지퍼가 달린 작은 가방' },
          { label: '풍경과 장면', examples: '초록색 절벽과 파도, 노을이 보이는 창가' },
          { label: '화면의 내용', examples: '주간 일정표가 있는 스크린샷, 지도가 나온 화면' },
        ],
        example: '파도가 부서지고 초록색 절벽이 보이는 바닷가',
        capture: { src: galleryInput, alt: '갤러리 검색 화면에서 바닷가 묘사를 입력한 기억나는 내용 칸 강조', focus: [4, 21.8, 92.1, 40.1] },
      },
      {
        title: '참고 사진으로 찾기',
        instruction: '닮은 사진을 찾고 싶다면 ‘사진 첨부’로 참고 사진을 고르세요. 사진만 넣어도 연결한 갤러리에서 찾아요.',
        capture: { src: galleryInput, alt: '갤러리 입력칸 아래 왼쪽의 사진 첨부 버튼 강조', focus: [3.1, 71.7, 14.2, 19.9] },
      },
      {
        title: '연결한 갤러리에서 검색하기',
        instruction: '‘사진 찾기’를 누르고 검색 결과에서 원하는 사진을 열어 보세요.',
        capture: { src: galleryInput, alt: '갤러리 입력칸 아래 오른쪽의 사진 찾기 버튼 강조', focus: [78.3, 71.7, 18.8, 19.9] },
      },
    ],
  },
  valuables: {
    id: 'valuables', label: '사진 등록해 두기', icon: Camera,
    steps: [
      {
        title: '홈에서 사진 등록 메뉴 열기',
        instruction: 'PC는 홈 상단의 ‘사진 등록해 두기’를 누르세요. 모바일은 오른쪽 위 메뉴(☰)의 ‘기록·보관’에서 고르세요.',
        capture: {
          src: homeDesktop, alt: 'PC 홈 화면 오른쪽 위, 사진 등록해 두기 링크 강조', focus: [62.69, 1.82, 7.14, 6.49],
        },
      },
      {
        title: '사진 보관함 열기',
        instruction: '소중한 물건은 잃어버리기 전에 미리 사진을 보관할 수 있어요. ‘로그인하고 시작하기’로 들어간 뒤 ‘물건 추가’를 누르세요.',
        capture: { src: valuablesLogin, alt: '사진 보관함의 로그인하고 시작하기 버튼 강조', focus: [7.96, 61.54, 85.88, 26.38] },
      },
      {
        title: '물건 이름과 사진 넣기',
        instruction: '‘사진 추가’에서 물건 사진을 고르고 ‘등록할 사진 선택’을 누르세요. 물건 이름과 분류를 정하고, 기억할 특징이 있으면 함께 적어 두세요.',
        walkthrough: [
          { caption: '1. 보관할 사진 고르기 (예시)', capture: { src: valuablesPick, alt: '물건 사진 추가 창에 지갑 사진 한 장을 올리고 등록할 사진 선택 버튼을 강조한 모습', focus: [79, 87.5, 17.7, 8.1] } },
          { caption: '2. 이름과 특징 적기 (예시)', capture: { src: valuablesRegister, alt: '검정 가죽 지갑의 이름과 특징을 입력한 물건 등록 양식', focus: [6.5, 9.6, 86.9, 8.7] } },
        ],
        note: '‘등록 내용 확인’을 누르고 ‘저장 범위를 확인했어요’에 체크한 뒤 ‘등록하기’를 누르면 선택한 사진과 물건 정보가 계정에 저장돼요.',
      },
      {
        title: '등록한 사진으로 분실물 찾기',
        instruction: '보관함에서 물건을 열고 ‘이 사진으로 분실물 찾기’를 누르세요. 사용할 사진을 고르고 ‘선택한 사진 가져가기’에 체크한 뒤 ‘분실물 검색 화면으로’를 누르세요.',
        walkthrough: [
          { caption: '1. 등록한 물건에서 버튼 찾기 (예시)', capture: { src: valuablesTransferAction, alt: '물건 상세의 이 사진으로 분실물 찾기 버튼 강조', focus: [1, 11, 51, 81] } },
          { caption: '2. 가져갈 사진 확인하기 (예시)', capture: { src: valuablesTransfer, alt: '선택한 사진 1장 가져가기에 체크하고 분실물 검색 화면으로 버튼이 활성화된 예시', focus: [5.3, 67, 46.3, 23.3] } },
        ],
        note: '가져온 사진이 검색창에 붙어요. 필요하면 기억나는 특징을 적고 검색 버튼을 눌러 시작하세요.',
      },
    ],
  },
  history: {
    id: 'history', label: '찾은 기록', icon: Bookmark,
    steps: [
      {
        title: '홈에서 찾은 기록 열기',
        instruction: 'PC는 홈 상단의 ‘찾은 기록’을 누르세요. 모바일은 오른쪽 위 메뉴(☰)의 ‘기록·보관’에서 고르세요.',
        capture: {
          src: homeDesktop, alt: 'PC 홈 화면 오른쪽 위, 찾은 기록 링크 강조', focus: [56.45, 1.82, 4.05, 6.49],
        },
      },
      {
        title: '지난 검색 열기',
        instruction: '‘찾은 분실물’이나 ‘갤러리에서 찾은 사진’에서 검색 제목을 누르면 결과를 다시 볼 수 있어요. 이 브라우저의 검색 기록이 표시돼요.',
        capture: { src: historyFound, alt: '찾은 분실물 영역에서 남색 접이식 우산 검색 기록의 제목과 열기 위치 강조', focus: [5.1, 58, 80.2, 27] },
      },
      {
        title: '북마크한 항목 다시 보기',
        instruction: '결과 상세에서 북마크를 누르면 ‘북마크한 분실물’이나 ‘갤러리에서 북마크한 사진’에 모여요. 보관기관이나 사진을 다시 확인할 때 열어 보세요.',
        capture: { src: historyBookmarks, alt: '찾은 기록 화면의 북마크한 분실물 보관 영역' },
      },
    ],
  },
  direct: {
    id: 'direct', label: '직접 찾기', icon: SlidersHorizontal,
    steps: [
      {
        title: '홈에서 직접 찾기 열기',
        instruction: '홈 상단의 ‘직접 찾기’를 누르세요. 모바일은 오른쪽 위 메뉴(☰)의 ‘검색’에서도 열 수 있어요.',
        capture: {
          src: homeDesktop, alt: 'PC 홈 화면 왼쪽 위, 직접 찾기 링크 강조', focus: [25.98, 1.82, 4.05, 6.49],
        },
      },
      {
        title: '일반 검색 또는 AI 검색 고르기',
        instruction: '이름을 알고 있으면 ‘일반 검색’에 ‘우산’처럼 짧게 적어 보세요. ‘남색 접이식 우산을 일주일 전에 잃어버렸어요’처럼 특징과 시점을 함께 적을 때는 ‘AI로 검색하기’를 선택하세요.',
        capture: { src: directSearch, alt: '직접 찾기에서 일반 검색을 선택하고 우산을 입력한 화면', focus: [29.2, 11.71, 54.58, 36.04] },
      },
      {
        title: '검색 조건으로 범위 좁히기',
        instruction: '‘검색 조건’을 열면 물품 분류, 분실 예상 지역, 색상, 습득 시작일과 종료일을 고를 수 있어요. 기억나는 조건을 골라 ‘조건 적용’을 누르세요.',
        capture: { src: directFilters, alt: '직접 찾기에서 검색 조건을 펼친 화면의 분실 예상 지역 강조', focus: [50.74, 22.53, 47.35, 24] },
      },
    ],
  },
} satisfies Record<string, GuideTopic>

export const guideTopicGroups: { label: string; topics: GuideTopic[] }[] = [
  { label: '검색', topics: [topics.lost, topics.gallery, topics.direct] },
  { label: '기록·보관', topics: [topics.history, topics.valuables] },
]

export const guideTopics = guideTopicGroups.flatMap(group => group.topics)
