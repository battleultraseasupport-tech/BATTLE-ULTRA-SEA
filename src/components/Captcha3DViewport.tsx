import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  buildCaptchaSubjectGroup,
  buildCompassDialBackdrop,
  disposeObject3D,
} from '../lib/captcha3dModels.ts';

interface Captcha3DViewportProps {
  shapeId: string;
  angleDeg: number;
  accent: 'cyan' | 'amber';
  onStepRotate?: (deltaDeg: number) => void;
}

const detectSoftwareWebGL = (): boolean => {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
};

function FallbackShape({ shapeId }: { shapeId: string }) {
  switch (shapeId) {
    case 'anchor':
      return (
        <svg viewBox="0 0 64 64" className="h-20 w-20 drop-shadow-[0_4px_10px_rgba(250,204,21,0.5)]" fill="none">
          <circle cx="32" cy="12" r="5" stroke="#fde047" strokeWidth="3.5" />
          <path d="M32 17V54" stroke="#fde047" strokeWidth="4.5" strokeLinecap="round" />
          <path d="M21 25H43" stroke="#9b6232" strokeWidth="4.5" strokeLinecap="round" />
          <path d="M14 38C14 48 22 54 32 54C42 54 50 48 50 38" stroke="#fbbf24" strokeWidth="4.5" strokeLinecap="round" />
          <path d="M10 42L14 34L20 40" fill="#e2e8f0" />
          <path d="M54 42L50 34L44 40" fill="#e2e8f0" />
        </svg>
      );
    case 'sword':
      return (
        <svg viewBox="0 0 64 64" className="h-20 w-20 drop-shadow-[0_4px_10px_rgba(226,232,240,0.45)]" fill="none">
          <path d="M32 6L38 18V42H26V18L32 6Z" fill="#e2e8f0" stroke="#f8fafc" strokeWidth="2" />
          <path d="M18 42H46" stroke="#facc15" strokeWidth="5" strokeLinecap="round" />
          <path d="M32 42V55" stroke="#5c3317" strokeWidth="5.5" strokeLinecap="round" />
          <circle cx="32" cy="56" r="4" fill="#fde047" />
        </svg>
      );
    case 'key':
      return (
        <svg viewBox="0 0 64 64" className="h-20 w-20 drop-shadow-[0_4px_10px_rgba(250,204,21,0.5)]" fill="none">
          <circle cx="32" cy="16" r="9" stroke="#fde047" strokeWidth="4.5" />
          <circle cx="32" cy="16" r="4" fill="#22d3ee" />
          <path d="M32 25V55" stroke="#fde047" strokeWidth="4.5" strokeLinecap="round" />
          <path d="M32 42H45" stroke="#f59e0b" strokeWidth="4.5" strokeLinecap="round" />
          <path d="M32 50H42" stroke="#f59e0b" strokeWidth="4.5" strokeLinecap="round" />
        </svg>
      );
    case 'ship':
    default:
      return (
        <svg viewBox="0 0 64 64" className="h-20 w-20 drop-shadow-[0_4px_10px_rgba(56,189,248,0.45)]" fill="none">
          <path d="M32 6C42 18 46 32 45 50L32 56L19 50C18 32 22 18 32 6Z" fill="#7c4a26" stroke="#fde047" strokeWidth="2.5" />
          <path d="M19 30H45" stroke="#f8fafc" strokeWidth="6" strokeLinecap="round" />
          <circle cx="32" cy="30" r="4" fill="#dc2626" />
        </svg>
      );
  }
}

export function Captcha3DViewport({
  shapeId,
  angleDeg,
  accent,
  onStepRotate,
}: Captcha3DViewportProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [webglFailed, setWebglFailed] = useState(false);

  const stateRef = useRef({
    targetRad: -THREE.MathUtils.degToRad(angleDeg),
    currentRad: -THREE.MathUtils.degToRad(angleDeg),
    requestRender: () => {},
    swapShape: (_nextShapeId: string, _snapDeg: number) => {},
  });

  const onStepRotateRef = useRef(onStepRotate);
  onStepRotateRef.current = onStepRotate;

  const dragStartXRef = useRef<number | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container || webglFailed) return;

    let disposed = false;
    let rafId = 0;
    let timerId = 0;
    let resizeObserver: ResizeObserver | null = null;
    let renderer: THREE.WebGLRenderer | null = null;
    let envTarget: THREE.WebGLRenderTarget | null = null;
    let currentSubject: THREE.Group | null = null;
    let dialBackdrop: THREE.Group | null = null;

    try {
      const isSoftwareGl = detectSoftwareWebGL();
      const accentHex = accent === 'cyan' ? 0x22d3ee : 0xfbbf24;

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x06101f);

      const width = Math.max(container.clientWidth, 140);
      const height = Math.max(container.clientHeight, 140);

      const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 30);
      camera.position.set(0.28, -0.58, 4.35);
      camera.lookAt(0, 0, 0.08);

      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.18;
      renderer.setPixelRatio(
        isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2)
      );
      renderer.setSize(width, height);
      renderer.shadowMap.enabled = !isSoftwareGl;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      container.appendChild(renderer.domElement);

      const pmremGenerator = new THREE.PMREMGenerator(renderer);
      envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
      scene.environment = envTarget.texture;
      pmremGenerator.dispose();

      const hemiLight = new THREE.HemisphereLight(0xbbe6ff, 0x091324, 0.9);
      scene.add(hemiLight);

      const keyLight = new THREE.DirectionalLight(0xfff1d6, 2.3);
      keyLight.position.set(2.8, 3.4, 4.2);
      if (!isSoftwareGl) {
        keyLight.castShadow = true;
        keyLight.shadow.mapSize.width = 512;
        keyLight.shadow.mapSize.height = 512;
        keyLight.shadow.camera.near = 0.5;
        keyLight.shadow.camera.far = 12;
        keyLight.shadow.camera.left = -2.2;
        keyLight.shadow.camera.right = 2.2;
        keyLight.shadow.camera.top = 2.2;
        keyLight.shadow.camera.bottom = -2.2;
        keyLight.shadow.bias = -0.0005;
        keyLight.shadow.normalBias = 0.02;
      }
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(accentHex, 1.45);
      rimLight.position.set(-3.2, -1.8, 2.4);
      scene.add(rimLight);

      dialBackdrop = buildCompassDialBackdrop(accentHex);
      scene.add(dialBackdrop);

      const pivotGroup = new THREE.Group();
      pivotGroup.position.set(0, 0, 0.06);
      scene.add(pivotGroup);

      currentSubject = buildCaptchaSubjectGroup(shapeId);
      pivotGroup.add(currentSubject);
      pivotGroup.rotation.z = stateRef.current.currentRad;

      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }

      let renderBusy = false;
      let renderDirty = false;
      let lastTime = performance.now();

      const activeRenderer = renderer;

      function afterDraw(cb: () => void) {
        const gl = activeRenderer.getContext() as WebGL2RenderingContext;
        if (!gl || typeof gl.fenceSync !== 'function') {
          timerId = window.setTimeout(cb, 80);
          return;
        }
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) {
            if (sync) gl.deleteSync(sync);
            return;
          }
          const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            timerId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            timerId = window.setTimeout(cb, 80);
          }
        };
        timerId = window.setTimeout(poll, 5);
      }

      function requestRender() {
        if (disposed) return;
        if (renderBusy) {
          renderDirty = true;
          return;
        }
        renderBusy = true;
        rafId = requestAnimationFrame((now) => {
          if (disposed) return;
          renderDirty = false;
          const delta = Math.min((now - lastTime) / 1000, 0.1);
          lastTime = now;

          const diff = stateRef.current.targetRad - stateRef.current.currentRad;
          if (Math.abs(diff) > 0.002) {
            stateRef.current.currentRad = THREE.MathUtils.damp(
              stateRef.current.currentRad,
              stateRef.current.targetRad,
              15,
              Math.max(delta, 1 / 60)
            );
            if (Math.abs(stateRef.current.targetRad - stateRef.current.currentRad) <= 0.002) {
              stateRef.current.currentRad = stateRef.current.targetRad;
            } else {
              renderDirty = true;
            }
          } else {
            stateRef.current.currentRad = stateRef.current.targetRad;
          }

          pivotGroup.rotation.z = stateRef.current.currentRad;
          activeRenderer.render(scene, camera);

          const done = () => {
            renderBusy = false;
            if (renderDirty && !disposed) requestRender();
          };
          if (isSoftwareGl) afterDraw(done);
          else done();
        });
      }

      stateRef.current.requestRender = requestRender;
      stateRef.current.swapShape = (nextShapeId: string, snapDeg: number) => {
        if (currentSubject) {
          pivotGroup.remove(currentSubject);
          disposeObject3D(currentSubject);
        }
        currentSubject = buildCaptchaSubjectGroup(nextShapeId);
        pivotGroup.add(currentSubject);
        const rad = -THREE.MathUtils.degToRad(snapDeg);
        stateRef.current.currentRad = rad;
        stateRef.current.targetRad = rad;
        pivotGroup.rotation.z = rad;
        requestRender();
      };

      resizeObserver = new ResizeObserver(() => {
        if (!container || disposed) return;
        const w = Math.max(container.clientWidth, 140);
        const h = Math.max(container.clientHeight, 140);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        activeRenderer.setSize(w, h);
        requestRender();
      });
      resizeObserver.observe(container);

      requestRender();
    } catch {
      setWebglFailed(true);
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      clearTimeout(timerId);
      resizeObserver?.disconnect();
      if (currentSubject) disposeObject3D(currentSubject);
      if (dialBackdrop) disposeObject3D(dialBackdrop);
      envTarget?.dispose();
      if (renderer) {
        renderer.dispose();
        if (renderer.domElement.parentNode === container) {
          container.removeChild(renderer.domElement);
        }
      }
    };
  }, [accent, webglFailed]);

  const prevShapeRef = useRef(shapeId);
  useEffect(() => {
    if (prevShapeRef.current !== shapeId) {
      prevShapeRef.current = shapeId;
      stateRef.current.swapShape(shapeId, angleDeg);
    }
  }, [shapeId, angleDeg]);

  useEffect(() => {
    const nextRad = -THREE.MathUtils.degToRad(angleDeg);
    if (Math.abs(stateRef.current.targetRad - nextRad) > 0.0001) {
      stateRef.current.targetRad = nextRad;
      stateRef.current.requestRender();
    }
  }, [angleDeg]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onStepRotateRef.current) return;
    dragStartXRef.current = e.clientX;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartXRef.current === null || !onStepRotateRef.current) return;
    const dx = e.clientX - dragStartXRef.current;
    if (Math.abs(dx) >= 34) {
      onStepRotateRef.current(dx > 0 ? 45 : -45);
      dragStartXRef.current = e.clientX;
    }
  };

  const handlePointerUp = () => {
    dragStartXRef.current = null;
  };

  if (webglFailed) {
    return (
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`flex h-full w-full items-center justify-center bg-[#06101f] touch-none select-none ${
          onStepRotate ? 'cursor-grab active:cursor-grabbing' : ''
        }`}
      >
        <div
          style={{ transform: `rotate(${angleDeg}deg)` }}
          className="transition-transform duration-150"
        >
          <FallbackShape shapeId={shapeId} />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={mountRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      className={`h-full w-full touch-none select-none ${
        onStepRotate ? 'cursor-grab active:cursor-grabbing' : ''
      }`}
    />
  );
}
