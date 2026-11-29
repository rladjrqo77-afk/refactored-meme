// 3D 화면을 켜는 파일입니다.
// 지금은 빈 공간과 조명만 준비합니다.
//
// 앞으로 이 화면에서 아래 동작을 하나씩 시험합니다.
//   1. flower-star.glb 모델 불러오기
//   2. 누르기
//   3. 늘리기
//   4. 분리하기
//   5. 펀칭
//   6. 굽기
//
// 각 동작은 새 파일로 나눠 넣을 예정입니다.

import * as THREE from 'three';
import { settings } from './settings.js';

const view = document.querySelector('#view');

// 물체를 올려 둘 빈 공간
const scene = new THREE.Scene();
scene.background = new THREE.Color(settings.background);

// 공간을 바라보는 카메라
const camera = new THREE.PerspectiveCamera(
  settings.camera.fov,
  view.clientWidth / view.clientHeight,
  settings.camera.near,
  settings.camera.far,
);
camera.position.set(
  settings.camera.position.x,
  settings.camera.position.y,
  settings.camera.position.z,
);
camera.lookAt(
  settings.camera.lookAt.x,
  settings.camera.lookAt.y,
  settings.camera.lookAt.z,
);

// 카메라가 본 것을 화면에 그리는 도구
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(view.clientWidth, view.clientHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
view.appendChild(renderer.domElement);

// 조명. 모델이 들어와도 형태가 보이도록 미리 켜 둡니다.
scene.add(new THREE.AmbientLight(0xffffff, settings.light.ambient));
const sun = new THREE.DirectionalLight(0xffffff, settings.light.sun);
sun.position.set(
  settings.light.sunPosition.x,
  settings.light.sunPosition.y,
  settings.light.sunPosition.z,
);
scene.add(sun);

function fitToWindow() {
  const width = view.clientWidth;
  const height = view.clientHeight;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height);
}

window.addEventListener('resize', fitToWindow);

// 지금은 움직일 물체가 없어서, 같은 빈 화면을 계속 그립니다.
function draw() {
  requestAnimationFrame(draw);
  renderer.render(scene, camera);
}

draw();
