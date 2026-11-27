/**
 * GP Interior - Responsive Architectural Walkthrough Engine
 * - Desktop (>= 992px): Unchanged 1:1 Canvas Scroll-Scrubbing across 240 frames
 * - Tablet (768px - 991px): Slightly slower, smoothly eased Canvas Scroll-Scrubbing
 * - Mobile (< 768px): Pure Fullscreen Canvas with slower, silky touch momentum & reduced travel
 * - Honors prefers-reduced-motion cleanly
 */

(function () {
    'use strict';

    const TOTAL_FRAMES = 240;
    const FRAME_DIR = 'hero_bg/frames/';
    const TABLET_MIN = 768;
    const DESKTOP_MIN = 992;

    // Elements
    const heroSection = document.getElementById('hero-desktop-section');
    const stickyPin = document.getElementById('hero-sticky-pin');
    const canvas = document.getElementById('hero-canvas');
    const ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;
    const progressFill = document.getElementById('hero-progress-fill');
    const mobileVideo = document.getElementById('hero-mobile-video');

    if (!heroSection || !stickyPin || !canvas || !ctx) return;

    // Reduced-motion media query
    const motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    let prefersReducedMotion = motionQuery ? motionQuery.matches : false;

    // Viewport-calibrated animation profiles
    function getProfile(width) {
        if (width >= DESKTOP_MIN) {
            return {
                mode: 'desktop',
                lerp: 1,            // Immediate 1:1 desktop scroll response (unchanged)
                maxFrameRatio: 1,   // Full 240-frame walkthrough
                finishAtRatio: 1,   // Completes right as next section meets bottom edge
                preloadStep: 5
            };
        }
        if (width >= TABLET_MIN) {
            return {
                mode: 'tablet',
                lerp: 0.25,         // Responsive smooth easing without lagging behind scroll
                maxFrameRatio: 1,   // Full 240-frame walkthrough (Entrance -> Living -> Kitchen -> Bedroom)
                finishAtRatio: 0.84,// Completes cleanly before trust band rises over viewport
                preloadStep: 3
            };
        }
        return {
            mode: 'mobile',
            lerp: 0.24,             // Smooth damped easing that completes cleanly before trust band rises
            maxFrameRatio: 1,       // Full 240-frame walkthrough
            finishAtRatio: 0.78,    // Finish all 240 frames ~22% before #gp-trust-band rises from bottom
            preloadStep: 3
        };
    }

    // State
    const images = new Array(TOTAL_FRAMES);
    const loadedIndices = new Set();
    let currentRenderedIndex = -1;
    let targetProgress = 0;
    let smoothedProgress = 0;
    let rafId = null;
    let scrollTicking = false;
    let activeProfile = getProfile(window.innerWidth);
    let lastCssWidth = 0;
    let lastCssHeight = 0;

    function getFrameSrc(index) {
        const frameNum = String(index + 1).padStart(4, '0');
        return FRAME_DIR + 'frame_' + frameNum + '.webp';
    }

    function loadFrame(index, callback) {
        if (index < 0 || index >= TOTAL_FRAMES) return;
        if (images[index] && images[index].complete) {
            if (callback) callback(images[index]);
            return;
        }

        const img = new Image();
        img.src = getFrameSrc(index);
        img.onload = function () {
            images[index] = img;
            loadedIndices.add(index);
            if (callback) callback(img);
        };
        img.onerror = function () {};
    }

    function getClosestLoadedImage(targetIndex) {
        if (loadedIndices.has(targetIndex)) {
            return images[targetIndex];
        }
        if (loadedIndices.size === 0) return null;

        let closestIndex = -1;
        let minDiff = Infinity;
        for (const idx of loadedIndices) {
            const diff = Math.abs(idx - targetIndex);
            if (diff < minDiff) {
                minDiff = diff;
                closestIndex = idx;
            }
        }
        return closestIndex !== -1 ? images[closestIndex] : null;
    }

    function renderFrame(targetIndex) {
        const imgToDraw = getClosestLoadedImage(targetIndex);
        if (!imgToDraw || !imgToDraw.width || !imgToDraw.height) return;

        const canvasWidth = canvas.width;
        const canvasHeight = canvas.height;
        if (!canvasWidth || !canvasHeight) return;

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        const imgRatio = imgToDraw.width / imgToDraw.height;
        const canvasRatio = canvasWidth / canvasHeight;

        let renderWidth, renderHeight, offsetX, offsetY;

        if (canvasRatio > imgRatio) {
            renderWidth = canvasWidth;
            renderHeight = canvasWidth / imgRatio;
            offsetX = 0;
            offsetY = (canvasHeight - renderHeight) / 2;
        } else {
            renderWidth = canvasHeight * imgRatio;
            renderHeight = canvasHeight;
            offsetX = (canvasWidth - renderWidth) / 2;
            offsetY = 0;
        }

        ctx.fillStyle = '#0b0b0b';
        ctx.fillRect(0, 0, canvasWidth, canvasHeight);
        ctx.drawImage(imgToDraw, offsetX, offsetY, renderWidth, renderHeight);
        currentRenderedIndex = targetIndex;
    }

    function resizeCanvas(force) {
        const rect = stickyPin.getBoundingClientRect();
        const displayWidth = Math.max(1, Math.round(rect.width || window.innerWidth));
        const displayHeight = Math.max(1, Math.round(rect.height || window.innerHeight));

        if (!force && displayWidth === lastCssWidth && displayHeight === lastCssHeight) {
            return;
        }

        const dpr = Math.min(window.devicePixelRatio || 1, activeProfile.mode === 'mobile' ? 1.5 : 2);
        const targetW = Math.round(displayWidth * dpr);
        const targetH = Math.round(displayHeight * dpr);

        if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
        }
        lastCssWidth = displayWidth;
        lastCssHeight = displayHeight;

        if (currentRenderedIndex !== -1) {
            renderFrame(currentRenderedIndex);
        }
    }

    function startPreloading() {
        const maxFrameCount = prefersReducedMotion
            ? 1
            : Math.max(1, Math.ceil(TOTAL_FRAMES * activeProfile.maxFrameRatio));
        const step = activeProfile.preloadStep;

        // Priority 1: Immediate opening frame
        loadFrame(0, function () {
            if (currentRenderedIndex === -1) {
                renderFrame(0);
            }
        });

        if (prefersReducedMotion) return;

        // Priority 2: Keyframes across device-calibrated frame span
        for (let i = step; i < maxFrameCount; i += step) {
            loadFrame(i);
        }

        // Priority 3: Fill intermediate frames gently when idle for zero stepping on slow mobile scroll
        setTimeout(function () {
            let i = 1;
            const batchSize = 14;

            function loadBatch() {
                let count = 0;
                while (i < maxFrameCount && count < batchSize) {
                    if (!loadedIndices.has(i)) {
                        loadFrame(i);
                        count++;
                    }
                    i++;
                }
                if (i < maxFrameCount) {
                    if (window.requestIdleCallback) {
                        window.requestIdleCallback(loadBatch, { timeout: 150 });
                    } else {
                        setTimeout(loadBatch, 20);
                    }
                }
            }
            loadBatch();
        }, 100);
    }

    function applyProgress(progressValue) {
        if (prefersReducedMotion) {
            if (currentRenderedIndex !== 0) renderFrame(0);
            if (progressFill) progressFill.style.width = '0%';
            return;
        }

        const effectiveSpan = Math.max(1, Math.floor((TOTAL_FRAMES - 1) * activeProfile.maxFrameRatio));
        const targetFrameIndex = Math.min(effectiveSpan, Math.max(0, Math.round(progressValue * effectiveSpan)));

        if (targetFrameIndex !== currentRenderedIndex) {
            renderFrame(targetFrameIndex);
        }

        if (progressFill) {
            progressFill.style.width = (progressValue * 100).toFixed(1) + '%';
        }
    }

    function animateSmoothLoop() {
        rafId = null;

        const diff = targetProgress - smoothedProgress;
        if (Math.abs(diff) < 0.0006 || activeProfile.lerp >= 1 || prefersReducedMotion) {
            smoothedProgress = targetProgress;
            applyProgress(smoothedProgress);
            return;
        }

        smoothedProgress += diff * activeProfile.lerp;
        applyProgress(smoothedProgress);

        rafId = window.requestAnimationFrame(animateSmoothLoop);
    }

    function updateScrollState() {
        const rect = heroSection.getBoundingClientRect();
        const viewportH = stickyPin.getBoundingClientRect().height || window.innerHeight;
        const totalScrollable = Math.max(1, rect.height - viewportH);

        if (rect.bottom <= 0) {
            stickyPin.style.visibility = 'hidden';
            return;
        }
        stickyPin.style.visibility = 'visible';

        if (prefersReducedMotion) {
            targetProgress = 0;
            smoothedProgress = 0;
            applyProgress(0);
            return;
        }

        const frameTrackDistance = Math.max(1, totalScrollable * (activeProfile.finishAtRatio || 1));
        targetProgress = Math.max(0, Math.min(1, Math.max(0, -rect.top) / frameTrackDistance));

        if (activeProfile.lerp >= 1) {
            // Desktop: exact direct 1:1 frame scrubbing speed unchanged
            smoothedProgress = targetProgress;
            applyProgress(smoothedProgress);
        } else if (!rafId) {
            // Tablet & Mobile: smooth momentum catch-up loop
            rafId = window.requestAnimationFrame(animateSmoothLoop);
        }
    }

    function handleScroll() {
        if (!scrollTicking) {
            window.requestAnimationFrame(function () {
                updateScrollState();
                scrollTicking = false;
            });
            scrollTicking = true;
        }
    }

    function handleResize() {
        const nextProfile = getProfile(window.innerWidth);
        const modeChanged = nextProfile.mode !== activeProfile.mode;
        activeProfile = nextProfile;

        resizeCanvas(modeChanged);
        if (modeChanged) {
            startPreloading();
        }
        updateScrollState();
    }

    function init() {
        if (mobileVideo) {
            mobileVideo.pause();
        }
        activeProfile = getProfile(window.innerWidth);
        resizeCanvas(true);
        startPreloading();
        updateScrollState();

        window.addEventListener('scroll', handleScroll, { passive: true });
        window.addEventListener('resize', handleResize, { passive: true });
        window.addEventListener('orientationchange', function () {
            setTimeout(handleResize, 120);
        });

        if (motionQuery && motionQuery.addEventListener) {
            motionQuery.addEventListener('change', function (e) {
                prefersReducedMotion = e.matches;
                updateScrollState();
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
