function createHeroMedia(url, onFrameAvailable, onPlaybackError, { initialFrame = 0, detailOnly = false } = {}) {
  const rate = 24;
  const localFile = new URL(url, document.baseURI).protocol === 'file:';
  const network = new AbortController();
  const indexRequest = new AbortController();
  const frames = new Map();
  const decodedEnds = new Map();
  const groups = [];
  const transfers = { forward: null, seek: null };
  let presented = 0;
  let settled = true;
  let settleTimer;
  let stallTimer;
  let stalled = false;
  let lastProgress = 0;
  let opening;
  let target = initialFrame;
  let interacting = false;
  let direction = 1;
  let decoder;
  let video;
  let nativeFrame = -1;
  let soughtNativeFrame = -1;
  let nativeRequest;
  let localURL;
  let activeGroup;
  let samples;
  let bytes;
  let localChunks;
  let acceptsRanges;
  let deferredFullResponse = false;
  let largeFrames = false;
  let disposed = false;

  // Start the clock only for a requested, stationary frame. Ignore slow but
  // advancing downloads. The page checks visibility before acting on a stall.
  const watchForStall = () => {
    if (stallTimer !== undefined || stalled || !settled || !interacting || !target
      || video || disposed || frames.has(target) || (!detailOnly && target === presented)) return;
    const timeout = 3500;
    lastProgress = performance.now();
    const check = () => {
      stallTimer = undefined;
      if (video || disposed || frames.has(target) || (!detailOnly && target === presented)) return;
      const remaining = timeout - (performance.now() - lastProgress);
      if (remaining > 0) {
        stallTimer = setTimeout(check, remaining);
      } else {
        stalled = true;
        onFrameAvailable();
      }
    };
    stallTimer = setTimeout(check, timeout);
  };

  const releaseDecodedFrames = () => {
    indexRequest.abort();
    opening?.controller.abort();
    clearTimeout(stallTimer);
    for (const frame of frames.values()) frame.close();
    frames.clear();
    decodedEnds.clear();
    clearTimeout(settleTimer);
    for (const key of Object.keys(transfers)) cancelTransfer(key);
    groups.length = 0;
    if (decoder && decoder.state !== 'closed') decoder.close();
    decoder = undefined;
    bytes = undefined;
    samples = undefined;
    localChunks = undefined;
  };

  const seekVideo = () => {
    if (nativeRequest || soughtNativeFrame >= 0 || video.readyState < 1 || video.seeking || nativeFrame === target) return;
    soughtNativeFrame = target;
    // Once seeking starts, the old index no longer identifies the video surface.
    nativeFrame = -1;
    // Seek into the middle of the source frame to stay clear of timestamp rounding.
    video.currentTime = (target + .25) / rate;
  };

  // Native seeking needs byte ranges. If a static host ignores the one-byte
  // probe, use that same response as a seekable Blob, without a second download.
  const attachNativeSource = async () => {
    if (acceptsRanges === true) {
      video.src = url;
      return;
    }
    const controller = new AbortController();
    nativeRequest = controller;
    try {
      const headers = acceptsRanges === false ? {} : { Range: 'bytes=0-0' };
      const response = await fetch(url, { headers, signal: controller.signal });
      if (!response.ok) throw new Error('No se pudo cargar el video de portada');
      acceptsRanges = response.status === 206;
      if (acceptsRanges) {
        await response.arrayBuffer();
        if (!disposed) video.src = url;
      } else {
        const blob = await response.blob();
        if (disposed) return;
        localURL = URL.createObjectURL(blob);
        nativeFrame = -1;
        video.src = localURL;
      }
    } catch {
      if (!disposed) onPlaybackError();
    } finally {
      nativeRequest = undefined;
    }
  };

  const useNativeVideo = (direct = localFile) => {
    if (disposed || video) return;
    releaseDecodedFrames();
    video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = interacting ? 'auto' : 'metadata';
    video.addEventListener('loadedmetadata', onFrameAvailable);
    video.addEventListener('loadeddata', onFrameAvailable);
    video.addEventListener('error', () => {
      if (!disposed) onPlaybackError();
    });
    video.addEventListener('seeked', () => {
      if (!disposed && !nativeRequest) {
        const requested = soughtNativeFrame;
        soughtNativeFrame = -1;
        nativeFrame = Math.floor(video.currentTime * rate);
        const rangeEnd = video.seekable.length ? video.seekable.end(video.seekable.length - 1) : 0;
        if (!localFile && !localURL && nativeFrame !== requested && requested / rate > rangeEnd) {
          acceptsRanges = false;
          attachNativeSource();
          return;
        }
        onFrameAvailable();
      }
    });
    if (direct) {
      video.src = url;
    } else if (interacting || detailOnly) {
      attachNativeSource();
    } else {
      // Learn whether normal video seeking works while the poster is visible,
      // without asking the server for movie bytes before the first gesture.
      fetch(url, { method: 'HEAD', priority: 'low', signal: network.signal })
        .then(response => {
          if (acceptsRanges === undefined && response.headers.get('Accept-Ranges') === 'bytes') acceptsRanges = true;
        }).catch(() => {});
    }
  };

  const ready = group => groups[group] && groups[group].loaded === groups[group].limit;

  const nearestFrame = () => {
    let nearest = presented;
    for (const index of frames.keys()) {
      if ((index - nearest) * direction > 0 && (target - index) * direction >= 0) nearest = index;
    }
    return nearest;
  };

  const decodableEnd = group => {
    const chunk = groups[group];
    if (!chunk) return -1;
    if (ready(group)) return chunk.end;
    return chunk.loaded >= chunk.offset + samples[chunk.start][1] ? chunk.start : -1;
  };

  const decodeAround = () => {
    if (!decoder || !bytes) return;
    const group = samples[target][2];
    if (!localChunks) scheduleTransfer(group);
    if (activeGroup !== undefined) return;
    const nearby = [group];
    // Decoders always emit a GOP forwards. During reverse playback prepare
    // the preceding GOP before the scroll position enters it.
    if (!detailOnly && direction < 0 && !settled && presented > target && presented - target < 16) {
      nearby.unshift(group - 1);
    }
    if (!detailOnly && decodableEnd(group) < 0 && Math.sign(target - presented) === direction) {
      // During a continuous sweep the network may trail the finger. Decode the
      // nearest complete group that actually advances the frame on screen.
      const limit = samples[presented][2];
      for (let g = group - direction; (g - limit) * direction >= 0; g -= direction) {
        if (decodableEnd(g) >= 0) { nearby.push(g); break; }
      }
    }
    if (!detailOnly) nearby.push(group + direction, group - direction, group + 2 * direction);
    const wanted = [...new Set(nearby.filter(g => decodableEnd(g) >= 0))].slice(0, largeFrames ? 2 : 4);
    // A fast gesture may move past a GOP before its first paint. Keep its
    // closest usable frame until the canvas has presented newer pixels.
    const keep = nearestFrame();
    for (const [index, frame] of frames) {
      if (index === keep || wanted.includes(samples[index][2])) continue;
      frame.close();
      frames.delete(index);
      decodedEnds.delete(samples[index][2]);
    }
    const nextGroup = wanted.find(index => (decodedEnds.get(index) ?? -1) < decodableEnd(index));
    if (nextGroup === undefined) return;
    const { start } = groups[nextGroup];
    const end = decodableEnd(nextGroup);
    const currentDecoder = decoder;
    activeGroup = nextGroup;
    // A group starts on a keyframe and has no references to earlier groups.
    // Each new request can therefore start near the exact scroll position.
    try {
      if (localChunks?.[nextGroup]) {
        const chunk = localChunks[nextGroup];
        const offset = groups[nextGroup].offset;
        if (typeof bytes.setFromBase64 === 'function') {
          bytes.subarray(offset).setFromBase64(chunk);
        } else {
          const binary = atob(chunk);
          for (let i = 0; i < binary.length; i++) bytes[offset + i] = binary.charCodeAt(i);
        }
        localChunks[nextGroup] = null;
      }
      for (let index = start; index <= end; index += 1) {
        const [offset, length] = samples[index];
        currentDecoder.decode(new EncodedVideoChunk({
          type: index === start ? 'key' : 'delta',
          timestamp: Math.round(index * 1e6 / rate),
          data: bytes.subarray(offset, offset + length),
        }));
      }
    } catch {
      useNativeVideo();
      return;
    }
    currentDecoder.flush().then(() => {
      if (decoder !== currentDecoder) return;
      decodedEnds.set(nextGroup, end);
      activeGroup = undefined;
      onFrameAvailable();
      decodeAround();
    }).catch(() => useNativeVideo());
  };

  const cancelTransfer = key => {
    transfers[key]?.controller.abort();
    transfers[key] = null;
  };

  const scheduleTransfer = group => {
    if (acceptsRanges === false) {
      if (deferredFullResponse && interacting && !transfers.forward) {
        deferredFullResponse = false;
        startTransfer('forward', 0, groups.length - 1);
      }
      return;
    }
    const current = groups[group];
    if (detailOnly) {
      if (transfers.seek && transfers.seek.first !== group) cancelTransfer('seek');
      if (!ready(group) && !transfers.seek) startTransfer('seek', group, group);
      return;
    }
    // Warm the opening two seconds behind the poster. Once scrolling starts,
    // read a contiguous motion stream; reverse passes reuse the downloaded bytes.
    const background = transfers.forward;
    const seek = transfers.seek;
    if (seek && seek.first !== group && settled) cancelTransfer('seek');
    const behind = background && (group < background.first || group > background.last
      || current.loaded - background.cursor > 96 * 1024);
    // Wheel detents can arrive faster than an HTTP round trip. Keep receiving
    // the active stream and seek directly when the gesture actually pauses.
    if (interacting && settled && behind && !ready(group) && !transfers.seek) {
      startTransfer('seek', group, group);
    }
    if (background) return;
    let first = group;
    while (ready(first)) first++;
    const limit = interacting ? groups.length - 1 : samples[Math.min(55, samples.length - 1)][2];
    if (first > limit) return;
    let last = first;
    while (last < limit && !ready(last + 1)) last++;
    startTransfer('forward', first, last);
  };

  const startTransfer = async (key, first, last, prefix) => {
    const controller = prefix?.controller || new AbortController();
    const job = { first, last, cursor: prefix ? 0 : groups[first].loaded, controller };
    let limit = prefix ? Math.min(prefix.length, bytes.length) : groups[last].limit;
    transfers[key] = job;
    try {
      const response = prefix ? await prefix.response : await fetch(url, {
        headers: { Range: `bytes=${job.cursor}-${limit - 1}` },
        priority: detailOnly || !interacting ? 'low' : 'high',
        signal: controller.signal,
      });
      if (transfers[key] !== job) return;
      if (!response?.ok) throw new Error('No se pudo cargar el video de portada');
      acceptsRanges = response.status === 206;
      if (acceptsRanges) {
        const range = response.headers.get('Content-Range');
        if (range?.split('/')[0] !== `bytes ${job.cursor}-${limit - 1}`) {
          throw new Error('Rango de video incorrecto');
        }
      }
      // A static server can ignore Range. Use its existing full response once.
      if (!acceptsRanges) {
        if (!interacting && !detailOnly) {
          // A host without byte ranges would turn idle preparation into an
          // entire movie download. Wait for the user's first scroll instead.
          deferredFullResponse = true;
          controller.abort();
          return;
        }
        cancelTransfer(key === 'seek' ? 'forward' : 'seek');
        job.cursor = 0;
        first = 0;
        last = groups.length - 1;
        limit = groups[last].limit;
      }
      const reader = response.body.getReader();
      try {
        let group = first;
        while (job.cursor < limit) {
          const { value, done } = await reader.read();
          if (transfers[key] !== job) return;
          if (done) throw new Error('Rango de video incompleto');
          const length = Math.min(value.length, limit - job.cursor);
          bytes.set(value.subarray(0, length), job.cursor);
          job.cursor += length;
          if (length) lastProgress = performance.now();
          const previous = group;
          const previousEnd = decodableEnd(group);
          while (group <= last && job.cursor > groups[group].offset) {
            const chunk = groups[group];
            chunk.loaded = Math.max(chunk.loaded, Math.min(chunk.limit, job.cursor));
            if (chunk.loaded < chunk.limit) break;
            group++;
          }
          if (group <= last && (group !== previous || decodableEnd(group) !== previousEnd)) decodeAround();
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      if (transfers[key] === job && !controller.signal.aborted) useNativeVideo();
    } finally {
      if (transfers[key] === job) {
        transfers[key] = null;
        decodeAround();
      }
    }
  };

  // file:// does not permit fetch() of adjacent media. The local script holds
  // the identical MP4 samples grouped by keyframe, without any global binding.
  const readLocalIndex = () => new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const finish = () => {
      script.remove();
      indexRequest.signal.removeEventListener('abort', finish);
      if (script.film) resolve(script.film);
      else reject(new Error('No se pudo cargar el video local'));
    };
    script.onload = script.onerror = finish;
    indexRequest.signal.addEventListener('abort', finish, { once: true });
    script.src = url.replace(/\.mp4(?=\?|$)/, '.local.js');
    document.head.append(script);
  });

  const readNetworkIndex = async () => {
    const response = await fetch(url.replace(/\.mp4(?=\?|$)/, '.json'), { priority: 'low', signal: indexRequest.signal });
    if (!response.ok) throw new Error('No se pudo cargar el índice de video');
    return response.json();
  };

  const prepare = async () => {
    if (typeof VideoDecoder !== 'function') {
      useNativeVideo();
      return;
    }

    try {
      if (!localFile && !detailOnly) {
        // The first samples are at the front of every indexed MP4. Start one
        // bounded prefix alongside the index, and consume it in the same reader.
        const controller = new AbortController();
        const length = 512 * 1024;
        const response = fetch(url, {
          headers: { Range: `bytes=0-${length - 1}` },
          priority: 'low',
          signal: controller.signal,
        }).then(result => {
          if (result.ok && result.status !== 206 && !interacting) {
            acceptsRanges = false;
            deferredFullResponse = true;
            controller.abort();
          }
          return result;
        }).catch(() => null);
        opening = { controller, length, response };
      }
      const index = await (localFile ? readLocalIndex() : readNetworkIndex());
      if (disposed || video) return;
      lastProgress = performance.now();
      const config = {
        codec: index.codec,
        codedWidth: index.width,
        codedHeight: index.height,
        description: Uint8Array.from(atob(index.description), byte => byte.charCodeAt(0)),
        optimizeForLatency: true,
      };
      const support = await VideoDecoder.isConfigSupported(config);
      if (disposed || video) return;
      if (!support.supported) {
        useNativeVideo();
        return;
      }
      samples = index.samples;
      samples.forEach(([offset, length, group], frame) => {
        if (!groups[group]) groups[group] = { start: frame, offset, loaded: offset };
        groups[group].end = frame;
        groups[group].limit = offset + length;
      });
      const [lastOffset, lastLength] = samples.at(-1);
      localChunks = index.chunks;
      if (localChunks) {
        for (const group of groups) group.loaded = group.limit;
      }
      bytes = new Uint8Array(lastOffset + lastLength);
      largeFrames = index.width * index.height > 4e6;
      decoder = new VideoDecoder({
        output: frame => {
          const index = Math.round(frame.timestamp * rate / 1e6);
          const group = samples?.[index]?.[2];
          if (!samples || group !== activeGroup) {
            frame.close();
            return;
          }
          frames.get(index)?.close();
          frames.set(index, frame);
          if (index === target) onFrameAvailable();
        },
        error: () => useNativeVideo(),
      });
      decoder.configure(config);
      if (opening && !deferredFullResponse) {
        const end = Math.min(opening.length, bytes.length);
        const last = groups.findIndex(group => group.limit >= end);
        startTransfer('forward', 0, last, opening);
      }
      decodeAround();
    } catch {
      useNativeVideo();
    }
  };

  prepare();
  return {
    frameAt(position, drawnAt, active = true) {
      interacting ||= active;
      presented = Math.max(0, drawnAt ?? 0);
      if (position !== target) {
        const next = Math.sign(position - target);
        settled = stalled = false;
        clearTimeout(stallTimer);
        stallTimer = undefined;
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
          settled = true;
          decodeAround();
          watchForStall();
        }, 240);
        direction = next;
        target = position;
      }
      if (stalled && !video && !frames.has(target) && (detailOnly || position !== presented)) useNativeVideo(true);
      const advances = index => (index - presented) * direction > 0 && (target - index) * direction >= 0;
      if (video) {
        if (!interacting || nativeRequest) return null;
        if (!video.hasAttribute('src')) attachNativeSource();
        if (video.preload !== 'auto') video.preload = 'auto';
        if (!video.seeking && video.readyState >= 2) {
          if (nativeFrame === target) return { image: video, index: target };
          if (advances(nativeFrame)) {
            queueMicrotask(() => { if (!disposed) seekVideo(); });
            return { image: video, index: nativeFrame };
          }
        }
        seekVideo();
        return null;
      }
      decodeAround();
      watchForStall();
      if (frames.has(target)) return { image: frames.get(target), index: target };
      const closest = nearestFrame();
      return closest === presented ? null : { image: frames.get(closest), index: closest };
    },
    cachedFrame(position) {
      const image = frames.get(position);
      return image ? { image, index: position } : null;
    },
    dispose() {
      disposed = true;
      network.abort();
      nativeRequest?.abort();
      releaseDecodedFrames();
      if (video) {
        video.removeAttribute('src');
        video.load();
      }
      if (localURL) URL.revokeObjectURL(localURL);
    },
  };
}
