import React, { useEffect, useRef } from 'react';
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  ENTRY_GATE_Y,
  ENTRY_SPINE_X,
  EXIT_GATE_Y,
  EXIT_SPINE_X,
  TOP_AISLE_Y,
  BOTTOM_AISLE_Y,
} from '../engine/parkingLayout';
import {
  getVehicleBBox,
  TEMPORAL_CONFIRM_SEC,
} from '../engine/simulationEngine';
import type { ParkingSlot, Pedestrian, SimulationState, Vehicle } from '../types/simulation';

interface ParkingCanvasProps {
  simRef: React.MutableRefObject<SimulationState>;
  onSlotClick: (slotId: string) => void;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawCornerBrackets(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  len: number,
  color: string,
  lineWidth = 2
) {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  // TL
  ctx.moveTo(x, y + len);
  ctx.lineTo(x, y);
  ctx.lineTo(x + len, y);
  // TR
  ctx.moveTo(x + w - len, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + len);
  // BR
  ctx.moveTo(x + w, y + h - len);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w - len, y + h);
  // BL
  ctx.moveTo(x + len, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + h - len);
  ctx.stroke();
}

function drawRoadMarkings(ctx: CanvasRenderingContext2D, state: SimulationState) {
  const isNight = state.weather === 'night';
  const isRain = state.weather === 'rain';

  // Realistic matte parking-lot asphalt
  ctx.fillStyle = isNight ? '#14171d' : isRain ? '#23272e' : '#2d323a';
  ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

  // Subtle asphalt micro-grid texture
  ctx.strokeStyle = 'rgba(255,255,255,0.025)';
  ctx.lineWidth = 1;
  for (let gx = 0; gx < CANVAS_WIDTH; gx += 32) {
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, CANVAS_HEIGHT);
    ctx.stroke();
  }
  for (let gy = 0; gy < CANVAS_HEIGHT; gy += 32) {
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(CANVAS_WIDTH, gy);
    ctx.stroke();
  }

  // Wet asphalt specular puddles in rain mode
  if (isRain) {
    const puddles = [
      { x: 240, y: 152, rx: 55, ry: 18 },
      { x: 580, y: 418, rx: 72, ry: 20 },
      { x: 420, y: 150, rx: 48, ry: 16 },
      { x: 750, y: 416, rx: 60, ry: 18 },
    ];
    for (const p of puddles) {
      const grad = ctx.createRadialGradient(p.x, p.y, 4, p.x, p.y, p.rx);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.14)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, p.rx, p.ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Outer perimeter curb
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 3;
  drawRoundedRect(ctx, 18, 14, CANVAS_WIDTH - 36, CANVAS_HEIGHT - 28, 16);
  ctx.stroke();

  // Driving lane surfaces (slightly lighter matte asphalt)
  ctx.fillStyle = isNight ? '#1b1f27' : '#363c46';
  // Left entry spine
  ctx.fillRect(36, 114, 82, 452);
  // Right exit spine
  ctx.fillRect(844, 18, 82, 440);
  // Top driving aisle
  ctx.fillRect(114, 116, 734, 72);
  // Bottom driving aisle
  ctx.fillRect(114, 382, 734, 72);

  // Dashed lane centerlines
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
  ctx.lineWidth = 2;
  ctx.setLineDash([12, 12]);
  // Top aisle centerline
  ctx.beginPath();
  ctx.moveTo(132, TOP_AISLE_Y);
  ctx.lineTo(836, TOP_AISLE_Y);
  ctx.stroke();
  // Bottom aisle centerline
  ctx.beginPath();
  ctx.moveTo(132, BOTTOM_AISLE_Y);
  ctx.lineTo(836, BOTTOM_AISLE_Y);
  ctx.stroke();
  ctx.restore();

  // Directional Road Arrows
  const drawRoadArrow = (x: number, y: number, angle: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.28)';
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(-4, -9);
    ctx.lineTo(-4, -3.5);
    ctx.lineTo(-14, -3.5);
    ctx.lineTo(-14, 3.5);
    ctx.lineTo(-4, 3.5);
    ctx.lineTo(-4, 9);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  // Entry up arrows
  drawRoadArrow(ENTRY_SPINE_X, 535, -Math.PI / 2);
  drawRoadArrow(ENTRY_SPINE_X, 290, -Math.PI / 2);
  // Aisle right arrows
  [260, 490, 720].forEach((ax) => {
    drawRoadArrow(ax, TOP_AISLE_Y, 0);
    drawRoadArrow(ax, BOTTOM_AISLE_Y, 0);
  });
  // Exit up arrows
  drawRoadArrow(EXIT_SPINE_X, 290, -Math.PI / 2);
  drawRoadArrow(EXIT_SPINE_X, 92, -Math.PI / 2);

  // Pedestrian Crosswalk Zebra Stripes across left spine
  ctx.fillStyle = 'rgba(226, 232, 240, 0.22)';
  for (let i = 0; i < 5; i++) {
    ctx.fillRect(44 + i * 15, 276, 9, 16);
  }

  // Landscaped Concrete Median Island between Row C and Row B (y: 274..294)
  drawRoundedRect(ctx, 152, 275, 670, 19, 9);
  ctx.fillStyle = isNight ? '#13201b' : '#1b2e26';
  ctx.fill();
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Decorative solar street lamps + trees along median
  const lamps = [220, 410, 600, 760];
  lamps.forEach((lx) => {
    if (isNight) {
      const glow = ctx.createRadialGradient(lx, 284, 3, lx, 284, 88);
      glow.addColorStop(0, 'rgba(253, 224, 71, 0.24)');
      glow.addColorStop(0.5, 'rgba(253, 224, 71, 0.07)');
      glow.addColorStop(1, 'rgba(253, 224, 71, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(lx, 284, 88, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = isNight ? '#fef08a' : '#cbd5e1';
    ctx.beginPath();
    ctx.arc(lx, 284, 4, 0, Math.PI * 2);
    ctx.fill();
  });

  // Trees on median
  [315, 505, 685].forEach((tx) => {
    ctx.fillStyle = isNight ? '#064e3b' : '#059669';
    ctx.beginPath();
    ctx.arc(tx, 284, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = isNight ? '#047857' : '#34d399';
    ctx.beginPath();
    ctx.arc(tx - 2, 282, 4, 0, Math.PI * 2);
    ctx.fill();
  });

  // Painted bay stall boundary lines
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.25)';
  ctx.lineWidth = 2;
  for (const s of state.slots) {
    ctx.beginPath();
    // Side lines
    ctx.moveTo(s.x, s.y);
    ctx.lineTo(s.x, s.y + s.h);
    ctx.moveTo(s.x + s.w, s.y);
    ctx.lineTo(s.x + s.w, s.y + s.h);
    // Back curb line (away from aisle)
    if (s.pullDirection === 'down') {
      ctx.moveTo(s.x, s.y + s.h);
      ctx.lineTo(s.x + s.w, s.y + s.h);
    } else {
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.x + s.w, s.y);
    }
    ctx.stroke();
  }

  // Zone Labels painted subtly on asphalt
  ctx.font = '700 10px Inter, sans-serif';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.5)';
  ctx.textAlign = 'center';
  ctx.fillText('ENTRY GATE', ENTRY_SPINE_X, 566);
  ctx.fillText('EXIT', EXIT_SPINE_X, 34);
}

function drawEntryGateBarrier(ctx: CanvasRenderingContext2D, state: SimulationState) {
  const open = state.metrics.gateOpenAmount;
  const pivotX = 34;
  const pivotY = ENTRY_GATE_Y;

  // Entry Gate Kiosk Box
  drawRoundedRect(ctx, 22, pivotY - 12, 16, 24, 3);
  ctx.fillStyle = '#0f172a';
  ctx.fill();
  ctx.strokeStyle = open > 0.4 ? '#10b981' : '#f59e0b';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Status LED dot
  ctx.fillStyle = open > 0.4 ? '#10b981' : '#ef4444';
  ctx.beginPath();
  ctx.arc(30, pivotY, 3.5, 0, Math.PI * 2);
  ctx.fill();

  // Mechanical Entry Barrier Arm
  const armLength = 82 * (1 - open * 0.78);
  ctx.save();
  ctx.translate(pivotX + 4, pivotY);
  ctx.rotate(-open * 0.45);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, -3, armLength, 6);
  ctx.fillStyle = '#ef4444';
  for (let sx = 8; sx < armLength - 6; sx += 16) {
    ctx.fillRect(sx, -3, 8, 6);
  }
  ctx.restore();

  // Physical Digital Entry LED Signboard mounted cleanly below Row A (ZERO overlap with Entry Lane or bays!)
  const signX = 154;
  const signY = 545;
  const signW = 398;
  const signH = 27;

  // Glowing data conduit line from Entry Gate Kiosk to the LED Signboard
  ctx.save();
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.45)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(118, ENTRY_GATE_Y);
  ctx.lineTo(136, ENTRY_GATE_Y);
  ctx.lineTo(136, signY + signH / 2);
  ctx.lineTo(signX, signY + signH / 2);
  ctx.stroke();
  ctx.restore();

  drawRoundedRect(ctx, signX, signY, signW, signH, 6);
  ctx.fillStyle = 'rgba(4, 7, 15, 0.96)';
  ctx.fill();
  ctx.strokeStyle =
    state.metrics.availableSlots === 0
      ? '#ef4444'
      : state.detectionMode === 'legacy' && state.metrics.activeLegacyErrors > 0
        ? '#f97316'
        : '#10b981';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Blinking live LED dot
  ctx.fillStyle = state.metrics.availableSlots === 0 ? '#ef4444' : '#34d399';
  ctx.beginPath();
  ctx.arc(signX + 12, signY + signH / 2, 3.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.textAlign = 'left';
  ctx.font = '700 9.5px "JetBrains Mono", monospace';
  ctx.fillStyle = '#94a3b8';
  ctx.fillText('ENTRY LED:', signX + 21, signY + 17);

  ctx.font = '800 10.5px "JetBrains Mono", monospace';
  ctx.fillStyle = state.metrics.availableSlots === 0 ? '#f87171' : '#34d399';
  ctx.fillText(
    `${String(state.metrics.availableSlots).padStart(2, '0')}/${state.metrics.totalSlots} FREE`,
    signX + 94,
    signY + 17
  );

  ctx.fillStyle = '#334155';
  ctx.fillText('|', signX + 176, signY + 17);

  ctx.fillStyle = '#38bdf8';
  const targetStr = state.metrics.nearestSlotId
    ? `NEAREST: ${state.metrics.nearestSlotId} (${state.metrics.nearestSlotDistance}m)`
    : 'LOT FULL';
  ctx.fillText(targetStr, signX + 188, signY + 17);

  // Animated Exit Gate Kiosk & Lifting Barrier at Top-Right
  const exitOpen = state.metrics.exitGateOpenAmount;
  const exitPivotX = EXIT_SPINE_X + 40;
  const exitPivotY = EXIT_GATE_Y;

  drawRoundedRect(ctx, exitPivotX - 4, exitPivotY - 11, 14, 22, 3);
  ctx.fillStyle = '#0f172a';
  ctx.fill();
  ctx.strokeStyle = exitOpen > 0.35 ? '#10b981' : '#38bdf8';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  ctx.fillStyle = exitOpen > 0.35 ? '#10b981' : '#38bdf8';
  ctx.beginPath();
  ctx.arc(exitPivotX + 3, exitPivotY, 3, 0, Math.PI * 2);
  ctx.fill();

  const exitArmLen = 78 * (1 - exitOpen * 0.78);
  ctx.save();
  ctx.translate(exitPivotX - 4, exitPivotY);
  ctx.rotate(exitOpen * 0.45);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(-exitArmLen, -2.5, exitArmLen, 5);
  ctx.fillStyle = '#10b981';
  for (let sx = 8; sx < exitArmLen - 6; sx += 16) {
    ctx.fillRect(-sx - 8, -2.5, 8, 5);
  }
  ctx.restore();
}

function drawSlotOverlays(ctx: CanvasRenderingContext2D, state: SimulationState) {
  const pulse = 0.5 + 0.5 * Math.sin(state.time * 4.5);
  const nearestId = state.metrics.nearestSlotId;

  for (const s of state.slots) {
    const isNearest = s.id === nearestId && state.detectionMode === 'ai';
    const isSelected = s.id === state.selectedSlotId;

    let fillColor = 'rgba(16, 185, 129, 0.12)';
    let strokeColor = 'rgba(16, 185, 129, 0.55)';
    let badgeText = s.id;
    let badgeColor = '#34d399';

    if (state.detectionMode === 'ai') {
      if (s.state === 'available') {
        fillColor = isNearest
          ? `rgba(16, 185, 129, ${0.18 + pulse * 0.16})`
          : 'rgba(16, 185, 129, 0.10)';
        strokeColor = isNearest ? '#34d399' : 'rgba(16, 185, 129, 0.45)';
        badgeColor = '#34d399';
      } else if (s.state === 'verifying') {
        fillColor = `rgba(245, 158, 11, ${0.18 + pulse * 0.14})`;
        strokeColor = '#fbbf24';
        badgeColor = '#fbbf24';
      } else {
        fillColor = 'rgba(239, 68, 68, 0.16)';
        strokeColor = 'rgba(239, 68, 68, 0.72)';
        badgeColor = '#f87171';
      }
    } else {
      // LEGACY PIXEL-THRESHOLDING MODE
      if (s.legacyAnomaly !== 'none') {
        const flash = Math.sin(state.time * 12) > 0;
        fillColor = flash ? 'rgba(249, 115, 22, 0.34)' : 'rgba(239, 68, 68, 0.22)';
        strokeColor = '#fb923c';
        badgeColor = '#fdba74';
      } else if (s.legacyOccupied) {
        fillColor = 'rgba(239, 68, 68, 0.18)';
        strokeColor = 'rgba(239, 68, 68, 0.65)';
        badgeColor = '#f87171';
      } else {
        fillColor = 'rgba(16, 185, 129, 0.10)';
        strokeColor = 'rgba(16, 185, 129, 0.4)';
        badgeColor = '#34d399';
      }
    }

    if (s.reservedByVehicleId === "hold" && s.state === "available") {
      fillColor = "rgba(235,164,60,.32)";
      strokeColor = badgeColor = "#fbd27c";
      badgeText += " HELD";
    }
    // Polygon ROI Fill
    if (state.showIoUHeatmap || isNearest || s.state === 'verifying' || s.legacyAnomaly !== 'none') {
      drawRoundedRect(ctx, s.x + 3, s.y + 3, s.w - 6, s.h - 6, 6);
      ctx.fillStyle = fillColor;
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#38bdf8' : strokeColor;
      ctx.lineWidth = isNearest || isSelected ? 2.5 : 1.4;
      ctx.stroke();
    }

    // Slot ID Pill
    ctx.font = '700 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = badgeColor;
    ctx.fillText(badgeText, s.x + 8, s.y + 16);

    // Distance or IoU readout (bottom-right when occupied so it never collides with YOLO tag at top)
    ctx.textAlign = 'right';
    ctx.font = '600 9px "JetBrains Mono", monospace';
    if (state.detectionMode === 'ai') {
      if (s.currentIoU > 0.05) {
        ctx.fillStyle = s.currentIoU > 0.3 ? '#fde68a' : '#94a3b8';
        const iouY = s.state === 'verifying' ? s.y + 15 : s.y + s.h - 7;
        ctx.fillText(`IoU ${s.currentIoU.toFixed(2)}`, s.x + s.w - 7, iouY);
      } else {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
        ctx.fillText(`${s.distanceMeters}m`, s.x + s.w - 7, s.y + 15);
      }
    } else {
      ctx.fillStyle = s.legacyAnomaly !== 'none' ? '#fdba74' : '#94a3b8';
      ctx.fillText(`ΔL:${s.legacyBrightnessDelta}`, s.x + s.w - 7, s.y + 15);
    }

    // Nearest Recommended Slot Glow Tag
    if (isNearest) {
      ctx.save();
      drawRoundedRect(ctx, s.x + 11, s.cy - 10, s.w - 22, 20, 10);
      ctx.fillStyle = 'rgba(6, 78, 59, 0.9)';
      ctx.fill();
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.font = '700 9px Inter, sans-serif';
      ctx.fillStyle = '#a7f3d0';
      ctx.textAlign = 'center';
      ctx.fillText('★ NEAREST BAY', s.cx, s.cy + 3);
      ctx.restore();
    }

    // Temporal Smoothing Progress Bar (when verifying!)
    if (state.detectionMode === 'ai' && s.state === 'verifying') {
      const pct = Math.min(1, s.temporalTimer / TEMPORAL_CONFIRM_SEC);
      const barW = s.w - 18;
      const barX = s.x + 9;
      const barY = s.y + s.h - 19;

      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      drawRoundedRect(ctx, barX, barY, barW, 12, 4);
      ctx.fill();

      ctx.fillStyle = '#f59e0b';
      drawRoundedRect(ctx, barX + 1.5, barY + 1.5, Math.max(4, (barW - 3) * pct), 9, 3);
      ctx.fill();

      ctx.font = '700 8px "JetBrains Mono", monospace';
      ctx.fillStyle = '#fffbeb';
      ctx.textAlign = 'center';
      ctx.fillText(`CONFIRM ${s.temporalTimer.toFixed(1)}s`, s.cx, barY + 9);
    }

    // Legacy Anomaly Warning Banner
    if (state.detectionMode === 'legacy' && s.legacyAnomaly !== 'none') {
      const labelMap = {
        shadow_fp: 'SHADOW FALSE +',
        pedestrian_fp: 'PERSON FLICKER!',
        rain_fp: 'RAIN GLARE ERR',
        dark_car_fn: 'DARK CAR MISSED!',
      };
      const bannerW = s.w - 8;
      drawRoundedRect(ctx, s.x + 4, s.y + s.h - 21, bannerW, 16, 4);
      ctx.fillStyle = 'rgba(154, 52, 18, 0.92)';
      ctx.fill();
      ctx.strokeStyle = '#fb923c';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.font = '700 8px "JetBrains Mono", monospace';
      ctx.fillStyle = '#ffedd5';
      ctx.textAlign = 'center';
      ctx.fillText(labelMap[s.legacyAnomaly], s.cx, s.y + s.h - 10);
    }
  }
}

function drawGuidanceRibbon(ctx: CanvasRenderingContext2D, state: SimulationState) {
  if (!state.showGuidancePath || state.recommendedPath.length < 2) return;
  const pts = state.recommendedPath;

  ctx.save();
  // Outer neon glow
  ctx.strokeStyle =
    state.detectionMode === 'ai'
      ? 'rgba(16, 185, 129, 0.25)'
      : 'rgba(249, 115, 22, 0.2)';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();

  // Animated marching dashed core
  ctx.strokeStyle = state.detectionMode === 'ai' ? '#34d399' : '#fb923c';
  ctx.lineWidth = 3;
  ctx.setLineDash([10, 10]);
  ctx.lineDashOffset = -state.time * 48;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();

  // Pulsing destination target ring
  const dest = pts[pts.length - 1];
  const r = 10 + 5 * Math.sin(state.time * 5);
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(52, 211, 153, 0.85)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(dest.x, dest.y, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.restore();
}

function drawVehicle(ctx: CanvasRenderingContext2D, v: Vehicle, state: SimulationState) {
  const isNight = state.weather === 'night';
  const isRain = state.weather === 'rain';

  ctx.save();
  ctx.translate(v.x, v.y);
  ctx.rotate(v.angle);

  const halfL = v.length / 2;
  const halfW = v.width / 2;

  // Volumetric Headlight Cones (moving vehicles or night/rain)
  if (v.phase !== 'parked' || isNight) {
    const coneLen = isNight ? 95 : isRain ? 65 : 42;
    const coneAlpha = isNight ? 0.34 : isRain ? 0.18 : 0.10;
    const grad = ctx.createLinearGradient(halfL, 0, halfL + coneLen, 0);
    grad.addColorStop(0, `rgba(254, 249, 195, ${coneAlpha})`);
    grad.addColorStop(1, 'rgba(254, 249, 195, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(halfL - 2, -halfW + 3);
    ctx.lineTo(halfL + coneLen, -halfW - 22);
    ctx.lineTo(halfL + coneLen, halfW + 22);
    ctx.lineTo(halfL - 2, halfW - 3);
    ctx.closePath();
    ctx.fill();
  }

  // Drop Shadow
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  drawRoundedRect(ctx, -halfL + 3, -halfW + 4, v.length, v.width, 8);
  ctx.fill();

  // Wheels
  ctx.fillStyle = '#090d16';
  ctx.fillRect(halfL - 16, -halfW - 2, 11, 3);
  ctx.fillRect(halfL - 16, halfW - 1, 11, 3);
  ctx.fillRect(-halfL + 7, -halfW - 2, 11, 3);
  ctx.fillRect(-halfL + 7, halfW - 1, 11, 3);

  // Main Chassis Body
  const bodyGrad = ctx.createLinearGradient(0, -halfW, 0, halfW);
  bodyGrad.addColorStop(0, v.color);
  bodyGrad.addColorStop(0.55, v.color);
  bodyGrad.addColorStop(1, v.accentColor);
  drawRoundedRect(ctx, -halfL, -halfW, v.length, v.width, 8);
  ctx.fillStyle = bodyGrad;
  ctx.fill();
  ctx.strokeStyle = v.isDarkCar ? 'rgba(148, 163, 184, 0.35)' : 'rgba(15, 23, 42, 0.5)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Front Windshield
  ctx.fillStyle = '#0f172a';
  drawRoundedRect(ctx, halfL - 23, -halfW + 4, 12, v.width - 8, 3);
  ctx.fill();
  // Specular glass streak
  ctx.fillStyle = 'rgba(148, 163, 184, 0.25)';
  ctx.fillRect(halfL - 19, -halfW + 6, 3, v.width - 12);

  // Cabin Roof
  ctx.fillStyle = v.accentColor;
  drawRoundedRect(ctx, -halfL + 13, -halfW + 5, v.length - 36, v.width - 10, 4);
  ctx.fill();

  // Rear Windshield
  ctx.fillStyle = '#0f172a';
  drawRoundedRect(ctx, -halfL + 5, -halfW + 5, 8, v.width - 10, 2);
  ctx.fill();

  // Side Mirrors
  ctx.fillStyle = v.color;
  ctx.fillRect(halfL - 22, -halfW - 3, 4, 4);
  ctx.fillRect(halfL - 22, halfW - 1, 4, 4);

  // Headlight LED bars
  ctx.fillStyle = '#fef9c3';
  ctx.fillRect(halfL - 3, -halfW + 3, 3, 6);
  ctx.fillRect(halfL - 3, halfW - 9, 3, 6);

  // Taillights / Brake Lights / Reverse Lights
  if (v.phase === 'reversing_out') {
    ctx.shadowColor = '#f8fafc';
    ctx.shadowBlur = 10;
    ctx.fillStyle = '#ffffff';
  } else if (v.braking) {
    ctx.shadowColor = '#ef4444';
    ctx.shadowBlur = 10;
    ctx.fillStyle = '#ff2a2a';
  } else {
    ctx.fillStyle = '#991b1b';
  }
  ctx.fillRect(-halfL, -halfW + 3, 3, 6);
  ctx.fillRect(-halfL, halfW - 9, 3, 6);
  ctx.shadowBlur = 0;

  // Blinking Turn Signal
  if (v.turnSignal !== 'none' && Math.floor(state.time * 6) % 2 === 0) {
    const sy = v.turnSignal === 'left' ? -halfW + 1 : halfW - 5;
    ctx.shadowColor = '#f59e0b';
    ctx.shadowBlur = 8;
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(halfL - 4, sy, 4, 4);
    ctx.fillRect(-halfL, sy, 4, 4);
    ctx.shadowBlur = 0;
  }

  ctx.restore();

  // YOLOv8n Bounding Box & Confidence Label (only in AI mode with YOLO Overlay ON)
  if (state.showYoloOverlay && state.detectionMode === 'ai') {
    const bbox = getVehicleBBox(v);
    const pad = 4;
    const bx = bbox.x - pad;
    const by = bbox.y - pad;
    const bw = bbox.w + pad * 2;
    const bh = bbox.h + pad * 2;

    const boxColor = v.phase === 'parked' ? '#38bdf8' : '#22d3ee';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.32)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx, by, bw, bh);
    drawCornerBrackets(ctx, bx, by, bw, bh, 8, boxColor, 2);

    // Label tag pill
    const tagText = `${v.label} ${v.yoloConfidence.toFixed(2)}`;
    ctx.font = '700 9px "JetBrains Mono", monospace';
    const textW = ctx.measureText(tagText).width + 8;
    drawRoundedRect(ctx, bx, by - 14, textW, 13, 3);
    ctx.fillStyle = 'rgba(14, 116, 144, 0.92)';
    ctx.fill();
    ctx.fillStyle = '#ecfeff';
    ctx.textAlign = 'left';
    ctx.fillText(tagText, bx + 4, by - 4.5);
  }
}

function drawPedestrian(ctx: CanvasRenderingContext2D, p: Pedestrian, state: SimulationState) {
  const swing = Math.sin(p.walkPhase) * 3;
  const heading = Math.atan2(p.vy, p.vx);

  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(heading);

  // Shadow
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.beginPath();
  ctx.ellipse(2, 3, 7, 10, 0, 0, Math.PI * 2);
  ctx.fill();

  // Swinging Feet
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.arc(swing, -3.5, 2.6, 0, Math.PI * 2);
  ctx.arc(-swing, 3.5, 2.6, 0, Math.PI * 2);
  ctx.fill();

  // Shoulders / Shirt
  ctx.fillStyle = p.shirtColor;
  ctx.beginPath();
  ctx.ellipse(0, 0, 4.5, 8.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // Head
  ctx.fillStyle = '#fde68a';
  ctx.beginPath();
  ctx.arc(1, 0, 3.8, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  // YOLO Class-Filtered Box around Pedestrian
  if (state.showYoloOverlay && state.detectionMode === 'ai') {
    const bx = p.x - 13;
    const by = p.y - 13;
    ctx.save();
    ctx.strokeStyle = '#c084fc';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(bx, by, 26, 26);
    ctx.setLineDash([]);

    const tag = `person ${p.yoloConfidence.toFixed(2)} [IGNORED]`;
    ctx.font = '700 8.5px "JetBrains Mono", monospace';
    const tw = ctx.measureText(tag).width + 8;
    drawRoundedRect(ctx, bx - 10, by - 14, tw, 13, 3);
    ctx.fillStyle = 'rgba(88, 28, 135, 0.92)';
    ctx.fill();
    ctx.fillStyle = '#f3e8ff';
    ctx.textAlign = 'left';
    ctx.fillText(tag, bx - 6, by - 4.5);
    ctx.restore();
  }
}

function drawWeatherEffects(ctx: CanvasRenderingContext2D, state: SimulationState) {
  if (state.weather === 'shadows') {
    // Drifting multi-layered cloud shadows across the parking bays
    for (const c of state.clouds) {
      const grad = ctx.createRadialGradient(c.x, c.y, 12, c.x, c.y, c.rx);
      grad.addColorStop(0, `rgba(2, 6, 23, ${c.opacity})`);
      grad.addColorStop(0.65, `rgba(2, 6, 23, ${c.opacity * 0.65})`);
      grad.addColorStop(1, 'rgba(2, 6, 23, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, c.rx, c.ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (state.weather === 'rain') {
    ctx.save();
    ctx.strokeStyle = 'rgba(186, 230, 253, 0.36)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (const r of state.rain) {
      ctx.moveTo(r.x, r.y);
      ctx.lineTo(r.x - r.len * 0.25, r.y + r.len);
    }
    ctx.stroke();
    ctx.restore();
  } else if (state.weather === 'night') {
    // Subtle dark vignette for authentic night CCTV camera optics
    const vig = ctx.createRadialGradient(
      CANVAS_WIDTH / 2,
      CANVAS_HEIGHT / 2,
      200,
      CANVAS_WIDTH / 2,
      CANVAS_HEIGHT / 2,
      580
    );
    vig.addColorStop(0, 'rgba(2, 6, 23, 0)');
    vig.addColorStop(1, 'rgba(2, 6, 23, 0.42)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  }
}

function drawParticles(ctx: CanvasRenderingContext2D, state: SimulationState) {
  for (const pt of state.particles) {
    const alpha = Math.max(0, 1 - pt.life / pt.maxLife);
    ctx.save();
    ctx.globalAlpha = alpha;
    if (pt.kind === 'co2_toast' && pt.text) {
      ctx.font = '800 10.5px "JetBrains Mono", monospace';
      const tw = ctx.measureText(pt.text).width + 14;
      drawRoundedRect(ctx, pt.x - tw / 2, pt.y - 11, tw, 20, 10);
      ctx.fillStyle = 'rgba(6, 78, 59, 0.94)';
      ctx.fill();
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = '#a7f3d0';
      ctx.textAlign = 'center';
      ctx.fillText(pt.text, pt.x, pt.y + 3);
    } else {
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.size * (1 + pt.life * 0.6), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawCctvHud(ctx: CanvasRenderingContext2D, state: SimulationState) {
  // Plain authentic OpenCV camera overlay box in top-left corner
  drawRoundedRect(ctx, 24, 22, 122, 82, 4);
  ctx.fillStyle = 'rgba(17, 24, 39, 0.88)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(156, 163, 175, 0.45)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Blinking REC dot
  if (Math.floor(state.time * 2) % 2 === 0) {
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.arc(36, 36, 3.4, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.textAlign = 'left';
  ctx.font = '700 9.5px "JetBrains Mono", monospace';
  ctx.fillStyle = '#f9fafb';
  ctx.fillText('CAM-01 SIM', 45, 39);

  ctx.font = '600 9px "JetBrains Mono", monospace';
  ctx.fillStyle = state.detectionMode === 'ai' ? '#4ade80' : '#fb923c';
  ctx.fillText(
    state.detectionMode === 'ai' ? 'SIM: geometry' : 'Mode: Threshold',
    32,
    56
  );

  ctx.font = '500 8.5px "JetBrains Mono", monospace';
  ctx.fillStyle = '#d1d5db';
  ctx.fillText(`Simulated labels`, 32, 71);
  ctx.fillText(`ROIs : 24 bays`, 32, 84);
  ctx.fillText(`Speed: ${state.simSpeed}x`, 32, 97);
}

export const ParkingCanvas: React.FC<ParkingCanvasProps> = ({ simRef, onSlotClick }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId = 0;

    const render = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== CANVAS_WIDTH * dpr || canvas.height !== CANVAS_HEIGHT * dpr) {
        canvas.width = CANVAS_WIDTH * dpr;
        canvas.height = CANVAS_HEIGHT * dpr;
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      const state = simRef.current;
      drawRoadMarkings(ctx, state);
      drawGuidanceRibbon(ctx, state);
      drawSlotOverlays(ctx, state);
      drawEntryGateBarrier(ctx, state);

      // Draw vehicles sorted slightly so moving cars sit cleanly
      for (const v of state.vehicles) {
        drawVehicle(ctx, v, state);
      }

      // Draw pedestrians
      for (const p of state.pedestrians) {
        drawPedestrian(ctx, p, state);
      }

      drawWeatherEffects(ctx, state);
      drawParticles(ctx, state);
      drawCctvHud(ctx, state);

      ctx.restore();
      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(animId);
  }, [simRef]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = CANVAS_WIDTH / rect.width;
    const scaleY = CANVAS_HEIGHT / rect.height;
    const x = (e.clientX - rect.left) * scaleX;
    const y = (e.clientY - rect.top) * scaleY;

    const clicked = simRef.current.slots.find(
      (s: ParkingSlot) => x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h
    );
    if (clicked) {
      onSlotClick(clicked.id);
    }
  };

  return (
    <div className="overflow-hidden rounded-lg border border-gray-300 bg-white p-1.5 shadow-sm">
      <div className="mb-1.5 flex items-center justify-between px-1.5 text-xs text-gray-600">
        <span className="font-semibold text-gray-800">Overhead Camera Feed (Simulated CCTV)</span>
        <span className="text-[11px] text-gray-500">Click any bay to dispatch or depart a car</span>
      </div>
      <canvas
        ref={canvasRef}
        onClick={handleClick}
        className="block w-full h-auto cursor-pointer select-none rounded"
        style={{ aspectRatio: `${CANVAS_WIDTH} / ${CANVAS_HEIGHT}` }}
      />
    </div>
  );
};
