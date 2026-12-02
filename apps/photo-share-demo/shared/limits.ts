// 各个文字字段最多几个字。服务端按这里校验，前端输入框的 maxLength 也用这里的数，两边不会对不上。
export const LIMITS = {
  userName: 20,
  roomName: 30,
  destination: 40,
  planTitle: 40,
  planPlace: 60,
  planNote: 500,
  expenseName: 30,
  photoLocation: 60,
  photoTag: 20,
  photoNote: 500,
} as const;
