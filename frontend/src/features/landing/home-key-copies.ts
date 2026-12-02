export type HomeTheme = 'black' | 'white'

export type HomeKeyCopy = {
  id: string
  lines: readonly [string, string]
}

export const homeKeyCopies = {
  black: [
    { id: 'B01', lines: ['막막한 순간,', '작은 단서부터.'] },
    { id: 'B02', lines: ['보이지 않아도,', '찾을 수 있으니까.'] },
    { id: 'B03', lines: ['작은 단서 하나가,', '희망이 되는 순간.'] },
    { id: 'B04', lines: ['잃어버린 순간에도,', '가능성은 남아 있으니까.'] },
    { id: 'B05', lines: ['놓친 것과 잊은 것,', '다시 찾을 수 있기를.'] },
  ],
  white: [
    { id: 'W01', lines: ['기억나는 만큼만,', '그곳에서부터.'] },
    { id: 'W02', lines: ['모든 게 기억나지 않아도,', '찾기 시작할 수 있어요.'] },
    { id: 'W03', lines: ['희미한 기억도,', '하나의 단서가 되니까.'] },
    { id: 'W04', lines: ['백지 위에서,', '기억이 그려지는 순간.'] },
    { id: 'W05', lines: ['기억의 작은 조각으로,', '다시 마주하는 발견.'] },
  ],
} satisfies Record<HomeTheme, readonly [HomeKeyCopy, ...HomeKeyCopy[]]>
