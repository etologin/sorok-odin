"use strict";
const TournamentUI = (() => {
  const A = RoomAccounts;
  const phases = {registration:"Регистрация", active:"Идёт турнир", finished:"Завершён", cancelled:"Отменён"};
  const formats = '<option value="3">Bo3 · до двух побед</option><option value="5">Bo5 · до трёх побед</option>';
  const chooseFormat = (name, title) => `<label>${title}<select name="${name}">${formats}</select></label>`;

  function open(root, startId, {escape, back, signIn, enter}) {
    let id = startId, data, last = "", running = false, closed = false, notice = "", readError = false, reading = false, generation = 0, draftId;
    root.innerHTML = `<section class="panel tournament-panel">
      <div class="tournament-heading"><h2>Турниры</h2><button type="button" class="quiet" data-tour="back">Назад</button></div>
      <div class="tournament-body"></div><p class="notice tournament-notice" role="status"></p></section>`;
    const panel = root.querySelector(".tournament-panel");
    const body = panel.querySelector(".tournament-body");
    const status = panel.querySelector(".tournament-notice");
    const isCurrent = () => !closed && panel.isConnected;
    const stateNotice = value => {notice = value; if (isCurrent()) status.textContent = value;};

    function bracket(event) {
      const team = id => event.teams.find(pair => pair.id === id);
      const names = id => team(id)?.players.join(" и ") || "—";
      const champion = event.champion ? `<p class="tournament-champion">Победители <strong>${escape(names(event.champion))}</strong></p>` : "";
      const series = event.series.map(pair => {
        const playing = pair.games.at(-1);
        const canPlay = pair.teams.includes(event.myTeam);
        return `<article class="tournament-series"><h3>${pair.label} <small>Bo${pair.bestOf}</small></h3>
          <ul class="members">${pair.teams.map((id,i) => `<li${pair.winner === id ? ' class="tournament-winner"' : ""}>
            <span>${escape(names(id))}</span><strong>${pair.score[i]}</strong></li>`).join("")}</ul>
          ${pair.winner ? `<small>Прошли ${escape(names(pair.winner))}</small>`
            : `<div class="actions"><small>Партия ${pair.games.length}</small>
              ${canPlay ? `<button class="primary" data-match="${playing.id}" type="button">Играть</button>` : ""}
              <button class="quiet" data-match="${playing.id}" data-watch="true" type="button">Смотреть</button></div>`}</article>`;
      });
      if (series.length === 2) series.push('<article class="tournament-series"><h3>Финал</h3><p class="muted">Ждём победителей полуфиналов.</p></article>');
      return champion + `<div class="tournament-grid">${series.join("")}</div>`;
    }

    function registration(event) {
      const pending = event.invites.some(invite => !invite.incoming);
      const invites = event.invites.map(invite => `<li>
        <span>${invite.incoming ? "Приглашение от" : "Приглашение для"} <strong>${escape(invite.partner)}</strong></span>
        <div class="actions">${invite.incoming ? `<button type="button" class="primary" data-tour="accept" data-invite="${invite.id}">Принять</button>` : ""}
        <button type="button" class="quiet" data-tour="decline" data-invite="${invite.id}">${invite.incoming ? "Отклонить" : "Отменить"}</button></div>
      </li>`).join("");
      const pairs = event.teams.map(team => `<li>${escape(team.players.join(" и "))}${team.id === event.myTeam ? " · ваша пара" : ""}</li>`).join("");
      return `<div class="tournament-grid">
        <article class="tournament-series"><h3>Пары <small>${event.teams.length}/4</small></h3>
          ${pairs ? `<ul class="members">${pairs}</ul>` : '<p class="muted">Пока нет зарегистрированных пар.</p>'}</article>
        <article class="tournament-series"><h3>Участие</h3>
          ${invites ? `<ul class="members">${invites}</ul>` : ""}
          ${!A.signedIn ? '<button type="button" class="secondary" data-tour="sign-in">Войти в аккаунт</button>'
            : event.myTeam ? '<button type="button" class="quiet" data-tour="leave">Выйти из пары</button>'
            : pending || event.teams.length === 4 ? "" : `<form data-form="invite" class="tournament-form">
              <label>Логин напарника<input name="partner" required maxlength="16" autocomplete="off" autocapitalize="none"></label>
              <button class="secondary">Пригласить</button></form>`}</article>
        ${event.organizer ? `<div class="actions"><button class="primary" type="button" data-tour="start" ${event.teams.length === 4 ? "" : "disabled"}>Начать турнир</button>
          <button class="quiet" type="button" data-tour="cancel">Отменить турнир</button></div>` : ""}
      </div>`;
    }

    function paint() {
      if (!isCurrent() || !data) return;
      const signature = JSON.stringify([id, A.signedIn, data]);
      if (signature === last) return;
      last = signature;
      const active = document.activeElement;
      const draft = [...body.querySelectorAll("form input, form select")].map(input => [input.name, input.value]);
      if (id) {
        body.innerHTML = `<div class="tournament-heading"><div><h3>${escape(data.title)}</h3>
          <small>${phases[data.phase]} · Полуфиналы Bo${data.formats.semi} · Финал Bo${data.formats.final}</small></div>
          <button type="button" class="quiet" data-tour="list">Все турниры</button></div>
          ${data.phase === "registration" ? registration(data) : data.phase === "cancelled" ? "" : bracket(data)}`;
      } else {
        body.innerHTML = `<div class="tournament-grid"><div class="tournament-series"><h3>Список</h3>
          ${data.length ? `<ul class="members tournament-list">${data.map(event => `<li><div>
              <strong>${escape(event.title)}</strong><small>${phases[event.phase]} · ${event.pairs}/4 пар</small></div>
              <button class="quiet" type="button" data-open="${event.id}">Открыть</button></li>`).join("")}</ul>`
            : '<p class="muted">Пока нет турниров.</p>'}</div>
          <div class="tournament-series"><h3>Новый турнир</h3>${A.signedIn ?
            `<form data-form="create" class="tournament-form"><label>Название<input name="title" required maxlength="45"></label>
              ${chooseFormat("semi", "Полуфиналы")}${chooseFormat("final", "Финал")}<button class="primary">Создать турнир</button></form>`
            : '<button type="button" class="secondary" data-tour="sign-in">Войти в аккаунт</button>'}</div></div>`;
        const final = body.querySelector('select[name="final"]');
        if (final) final.value = "5";
      }
      for (const input of body.querySelectorAll("form input, form select")) {
        const saved = draft.find(([name]) => name === input.name);
        if (saved) input.value = saved[1];
        if (active?.name === input.name && saved) input.focus({preventScroll:true});
      }
    }

    async function refresh() {
      if (!isCurrent() || running || reading) return;
      const target = id, request = generation;
      reading = true;
      try {
        const result = target ? await A.tournament(target) : await A.tournaments();
        if (!isCurrent() || generation !== request || running) return;
        data = result;
        if (readError) stateNotice("");
        readError = false;
        paint();
      } catch (error) {
        if (isCurrent() && generation === request && !notice) {
          readError = true;
          stateNotice(error.message);
        }
      }
      finally {
        reading = false;
        if (generation !== request && !data) refresh();
      }
    }
    function navigate(target) {
      id = target;
      generation++;
      data = null;
      last = "";
      body.innerHTML = '<p class="muted" role="status">Загружаем…</p>';
      readError = false;
      stateNotice("");
      refresh();
    }
    async function change(request) {
      if (running) return;
      const target = id, version = ++generation;
      const isTarget = () => isCurrent() && generation === version;
      running = true;
      readError = false;
      stateNotice("");
      try {
        if (!target) {
          const signature = JSON.stringify(request);
          if (draftId?.signature !== signature) draftId = {signature, id:crypto.randomUUID()};
          const result = await A.createTournament({...request, id:draftId.id});
          draftId = null;
          if (isTarget()) navigate(result.id);
        } else {
          const result = await A.changeTournament(target, request);
          if (isTarget()) {
            data = result;
            paint();
          }
        }
      } catch (error) {if (isTarget()) stateNotice(error.message);}
      finally {
        running = false;
        if (!data || !isTarget()) refresh();
      }
    }

    panel.onclick = event => {
      const control = event.target.closest("button");
      if (!control) return;
      const action = control.dataset.tour;
      if (action === "back") back();
      else if (action === "list") navigate(null);
      else if (action === "sign-in") signIn();
      else if (control.dataset.open) navigate(control.dataset.open);
      else if (control.dataset.match) enter(id, control.dataset.match, control.dataset.watch === "true");
      else if (action === "cancel") {
        if (window.confirm("Отменить регистрацию и закрыть турнир?")) change({type:action});
      } else if (action) change({type:action, invite:control.dataset.invite});
    };
    body.onsubmit = event => {
      const form = event.target;
      event.preventDefault();
      const fields = new FormData(form);
      if (form.dataset.form === "invite") change({type:"invite", partner:fields.get("partner")});
      else change({title:fields.get("title"), semi:Number(fields.get("semi")), final:Number(fields.get("final"))});
    };
    navigate(id);
    const timer = setInterval(() => {if (!document.hidden) refresh();}, 4500);
    return {refresh, close() {closed = true; clearInterval(timer);}};
  }
  return {open};
})();
