(() => {
  "use strict";

  const VIDEO_ID = "ZZ19zhYnDKY";
  const state = {
    data: null,
    filtered: [],
    player: null,
    playerReady: false,
    activeId: -1,
    language: localStorage.getItem("aie-language") || "bilingual",
    autoScroll: localStorage.getItem("aie-autoscroll") !== "false",
  };

  const el = {
    player: document.getElementById("player"),
    search: document.getElementById("searchInput"),
    language: document.getElementById("languageSelect"),
    autoScroll: document.getElementById("autoScrollToggle"),
    cueList: document.getElementById("cueList"),
    chapterNav: document.getElementById("chapterNav"),
    resultCount: document.getElementById("resultCount"),
    emptyState: document.getElementById("emptyState"),
    segmentCount: document.getElementById("segmentCount"),
    durationLabel: document.getElementById("durationLabel"),
    currentTime: document.getElementById("currentTime"),
    totalTime: document.getElementById("totalTime"),
    progressBar: document.getElementById("progressBar"),
  };

  el.language.value = state.language;
  el.autoScroll.checked = state.autoScroll;

  const escapeHtml = (value) =>
    String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;",
    }[char]));

  const formatTime = (seconds, hours = true) => {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, "0");
    const ss = String(s).padStart(2, "0");
    return hours ? `${String(h).padStart(2, "0")}:${mm}:${ss}` : `${m}:${ss}`;
  };

  const formatDuration = (seconds) => {
    const total = Math.round(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.round((total % 3600) / 60);
    return h > 0 ? `${h} 小时 ${m} 分` : `${m} 分钟`;
  };

  const normalize = (value) => String(value).toLocaleLowerCase().normalize("NFKC").trim();

  function renderChapters() {
    const step = 1800;
    const chapters = [];
    for (let time = 0; time < state.data.duration; time += step) {
      chapters.push(time);
    }
    el.chapterNav.innerHTML = chapters
      .map((time) => `<button class="chapter-button" type="button" data-seek="${time}">${formatTime(time)}</button>`)
      .join("");
  }

  function renderCues() {
    const query = normalize(el.search.value);
    const source = state.data.segments;
    state.filtered = query
      ? source.filter((segment) => normalize(`${segment.zh} ${segment.en}`).includes(query))
      : source;

    el.resultCount.textContent = query
      ? `${state.filtered.length.toLocaleString()} / ${source.length.toLocaleString()} 段`
      : `${source.length.toLocaleString()} 段`;
    el.segmentCount.textContent = `${source.length.toLocaleString()} 段字幕`;
    el.emptyState.hidden = state.filtered.length > 0;

    el.cueList.innerHTML = state.filtered
      .map((segment) => {
        const id = segment.id;
        return `
          <article class="cue${id === state.activeId ? " active" : ""}" data-id="${id}" data-language="${state.language}">
            <button class="timestamp" type="button" data-seek="${segment.start}" aria-label="跳转到 ${formatTime(segment.start)}">${formatTime(segment.start)}</button>
            <div class="cue-text">
              <p class="cue-zh">${escapeHtml(segment.zh)}</p>
              <p class="cue-en">${escapeHtml(segment.en)}</p>
            </div>
          </article>`;
      })
      .join("");
  }

  function updateLanguage() {
    state.language = el.language.value;
    localStorage.setItem("aie-language", state.language);
    document.querySelectorAll(".cue").forEach((cue) => {
      cue.dataset.language = state.language;
    });
  }

  function seekTo(seconds, autoplay = true) {
    const time = Math.max(0, Math.min(Number(seconds) || 0, state.data?.duration || 0));
    history.replaceState(null, "", `#t=${Math.floor(time)}`);
    if (state.playerReady && state.player?.seekTo) {
      state.player.seekTo(time, true);
      if (autoplay) state.player.playVideo();
    } else {
      window.open(`https://www.youtube.com/watch?v=${VIDEO_ID}&t=${Math.floor(time)}s`, "_blank", "noopener");
    }
  }

  function findCueIndex(time) {
    const segments = state.data.segments;
    let low = 0;
    let high = segments.length - 1;
    let answer = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (segments[mid].start <= time) {
        answer = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return answer;
  }

  function setActiveCue(index, forceScroll = false) {
    if (index < 0 || index >= state.data.segments.length) return;
    const id = state.data.segments[index].id;
    if (id === state.activeId && !forceScroll) return;
    state.activeId = id;
    document.querySelectorAll(".cue.active").forEach((node) => node.classList.remove("active"));
    const active = el.cueList.querySelector(`[data-id="${id}"]`);
    if (!active) return;
    active.classList.add("active");
    if (state.autoScroll || forceScroll) {
      const listRect = el.cueList.getBoundingClientRect();
      const cueRect = active.getBoundingClientRect();
      if (forceScroll || cueRect.top < listRect.top + 40 || cueRect.bottom > window.innerHeight - 80) {
        active.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }

  function updatePlayback() {
    if (!state.playerReady || !state.player?.getCurrentTime) return;
    const time = state.player.getCurrentTime() || 0;
    const duration = state.player.getDuration() || state.data.duration;
    el.currentTime.textContent = formatTime(time);
    el.totalTime.textContent = formatTime(duration);
    el.progressBar.style.width = `${Math.min(100, (time / duration) * 100)}%`;
    setActiveCue(findCueIndex(time));
  }

  function moveCue(direction) {
    if (!state.data) return;
    const current = state.playerReady ? state.player.getCurrentTime() : 0;
    const index = findCueIndex(current);
    const next = Math.max(0, Math.min(state.data.segments.length - 1, index + direction));
    seekTo(state.data.segments[next].start);
    setActiveCue(next, true);
  }

  function bindEvents() {
    let searchTimer;
    el.search.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(renderCues, 120);
    });
    el.language.addEventListener("change", updateLanguage);
    el.autoScroll.addEventListener("change", () => {
      state.autoScroll = el.autoScroll.checked;
      localStorage.setItem("aie-autoscroll", String(state.autoScroll));
    });
    el.cueList.addEventListener("click", (event) => {
      const button = event.target.closest("[data-seek]");
      if (!button) return;
      seekTo(button.dataset.seek);
    });
    el.chapterNav.addEventListener("click", (event) => {
      const button = event.target.closest("[data-seek]");
      if (!button) return;
      seekTo(button.dataset.seek);
      document.querySelector(".transcript-column")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    document.addEventListener("keydown", (event) => {
      const tag = document.activeElement?.tagName;
      const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (event.key === "/" && !typing) {
        event.preventDefault();
        el.search.focus();
      } else if (!typing && event.key.toLowerCase() === "j") {
        event.preventDefault();
        moveCue(1);
      } else if (!typing && event.key.toLowerCase() === "k") {
        event.preventDefault();
        moveCue(-1);
      } else if (!typing && event.code === "Space" && state.playerReady) {
        event.preventDefault();
        const status = state.player.getPlayerState();
        if (status === 1) state.player.pauseVideo();
        else state.player.playVideo();
      } else if (event.key === "Escape" && document.activeElement === el.search) {
        el.search.value = "";
        renderCues();
        el.search.blur();
      }
    });
    window.addEventListener("hashchange", () => {
      const match = location.hash.match(/t=(\d+)/);
      if (match) seekTo(match[1], false);
    });
  }

  function initPlayer() {
    state.player = new YT.Player("player", {
      events: {
        onReady: () => {
          state.playerReady = true;
          setInterval(updatePlayback, 250);
          const match = location.hash.match(/t=(\d+)/);
          if (match) seekTo(match[1], false);
        },
        onStateChange: updatePlayback,
      },
    });
  }

  async function loadData() {
    const response = await fetch("data/subtitles.json");
    if (!response.ok) throw new Error(`字幕数据加载失败（${response.status}）`);
    const data = await response.json();
    data.segments = data.segments.map((segment, index) => ({ ...segment, id: index }));
    state.data = data;
    el.durationLabel.textContent = formatDuration(data.duration);
    el.totalTime.textContent = formatTime(data.duration);
    renderChapters();
    renderCues();
    const match = location.hash.match(/t=(\d+)/);
    if (match) setActiveCue(findCueIndex(Number(match[1])), true);
  }

  window.onYouTubeIframeAPIReady = initPlayer;
  bindEvents();
  loadData().catch((error) => {
    console.error(error);
    el.resultCount.textContent = "加载失败";
    el.segmentCount.textContent = "字幕数据加载失败";
    el.emptyState.hidden = false;
    el.emptyState.textContent = error.message;
  });
})();
