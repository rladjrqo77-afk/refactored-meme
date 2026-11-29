// 화면 숫자 모음.
// 여기 숫자만 바꾸면 배경색, 카메라, 조명이 바뀝니다.

export const settings = {
  // 배경색. # 대신 0x 를 붙입니다.
  background: 0xf6f1e8,

  camera: {
    fov: 40, // 화각. 작을수록 가까이 확대한 것처럼 보입니다.
    near: 0.1,
    far: 100,
    position: { x: 0, y: 0.8, z: 2.4 },
    lookAt: { x: 0, y: 0, z: 0 },
  },

  light: {
    ambient: 0.7, // 전체를 고르게 밝히는 빛
    sun: 1.15, // 한 방향에서 오는 빛
    sunPosition: { x: 2.2, y: 3.4, z: 1.8 },
  },
};
