/* JDigitalsRental Phase 2 — safe, additive game details popup.
   Uses the existing app.js games, pricing, availability and rental modal.
   No Firebase changes. */
(() => {
  const $ = id => document.getElementById(id);
  const overlay = $('jdrDetails');
  if (!overlay) return;
  let currentGame = null;
  let previousFocus = null;
  const escapeText = v => String(v ?? '');
  const peso = v => Number.isFinite(Number(v)) ? '₱' + Number(v).toLocaleString('en-PH') : 'Price TBA';
  const priceLine = (label, trophy, nonTrophy, extra = '') => {
    const row = document.createElement('div');
    row.className = 'jdr-details-price ' + extra;
    const heading = document.createElement('strong');
    heading.textContent = label;
    const values = document.createElement('span');
    values.textContent = '🏆 ' + peso(trophy) + '  •  🎮 ' + peso(nonTrophy);
    row.append(heading, values);
    return row;
  };
  const setGallery = game => {
    const gallery = $('jdrDetailsGallery');
    gallery.replaceChildren();
    const sources = [game.image, ...(Array.isArray(game.screenshots) ? game.screenshots : [])]
      .filter(src => typeof src === 'string' && src.trim() && !/^javascript:/i.test(src));
    const image = $('jdrDetailsImage');
    image.src = sources[0] || '';
    image.alt = escapeText(game.name) + ' cover';
    image.style.objectFit = 'cover';
    image.style.objectPosition = 'center 32%';
    for (const src of sources) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-label', 'View game image');
      const thumb = document.createElement('img');
      thumb.src = src;
      thumb.alt = '';
      button.appendChild(thumb);
      button.addEventListener('click', () => { image.src = src; });
      gallery.appendChild(button);
    }
  };
  // Embedded YouTube player; all media remains within the existing game details popup.
  const trailerLink = $('jdrDetailsTrailer');
  const trailerBox = document.createElement('section');
  trailerBox.id = 'jdrTrailerPlayer';
  trailerBox.hidden = true;
  trailerBox.style.cssText = 'margin-top:14px;padding:12px;border:1px solid #285c9a;border-radius:12px;background:#07162e';
  const trailerHead = document.createElement('div');
  trailerHead.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px';
  const trailerTitle = document.createElement('strong');
  trailerTitle.textContent = '🎬 Official Game Trailer';
  const stopButton = document.createElement('button');
  stopButton.type = 'button';
  stopButton.textContent = '✕ Close Video';
  stopButton.style.cssText = 'border:1px solid #467cb9;border-radius:8px;background:#122c4f;color:white;padding:8px;cursor:pointer';
  const soundButton = document.createElement('button');
  soundButton.type = 'button';
  soundButton.textContent = '🔊 Unmute';
  soundButton.style.cssText = 'border:1px solid #467cb9;border-radius:8px;background:#155a9c;color:white;padding:8px;cursor:pointer';
  const trailerControls = document.createElement('div');
  trailerControls.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end';
  trailerControls.append(soundButton,stopButton);
  trailerHead.append(trailerTitle,trailerControls);
  const trailerFrameWrap = document.createElement('div');
  trailerFrameWrap.style.cssText = 'width:100%;aspect-ratio:16/9;background:#000;border-radius:9px;overflow:hidden';
  const fallback = document.createElement('a');
  fallback.target = '_blank';
  fallback.rel = 'noopener noreferrer';
  fallback.textContent = '↗ If video cannot play, watch on YouTube';
  fallback.style.cssText = 'display:inline-block;color:#a5d6ff;margin-top:9px;font-size:12px';
  trailerBox.append(trailerHead,trailerFrameWrap,fallback);
  trailerLink.closest('.jdr-details-actions').insertAdjacentElement('afterend',trailerBox);
  trailerLink.textContent = '▶ Show Game Trailer';
  const note = overlay.querySelector('.jdr-details-note');
  if(note) note.textContent = 'Trailers with a YouTube link start automatically on mute. Tap Unmute for sound. Some videos or browsers may block embedded autoplay.';
  function trailerVideoId(urlText) {
    try {
      const url = new URL(urlText);
      if(url.protocol !== 'https:') return '';
      const host = url.hostname.toLowerCase();
      if(!['youtube.com','www.youtube.com','m.youtube.com','youtu.be','www.youtu.be','youtube-nocookie.com','www.youtube-nocookie.com'].includes(host)) return '';
      let id = '';
      if(host === 'youtu.be' || host === 'www.youtu.be') id = url.pathname.split('/')[1];
      else if(url.pathname === '/watch') id = url.searchParams.get('v');
      else if(/^\/(embed|shorts|live)\//.test(url.pathname)) id = url.pathname.split('/')[2];
      return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : '';
    } catch { return ''; }
  }
  let trailerMuted = true;
  function sendTrailerCommand(func) {
    const frame = trailerFrameWrap.querySelector('iframe');
    if (!frame?.contentWindow) return;
    frame.contentWindow.postMessage(JSON.stringify({event:'command',func,args:[]}),
      'https://www.youtube-nocookie.com');
  }
  function stopTrailer() {
    trailerFrameWrap.replaceChildren(); // Removing iframe stops the trailer.
    trailerBox.hidden = true;
    trailerLink.textContent = '▶ Show Game Trailer';
    trailerMuted = true;
    soundButton.textContent = '🔊 Unmute';
  }
  function playTrailer(game, muted = true) {
    const videoId = trailerVideoId(game?.trailerUrl);
    if (!videoId) return false;
    stopTrailer();
    trailerMuted = muted;
    const frame = document.createElement('iframe');
    frame.src = 'https://www.youtube-nocookie.com/embed/' + videoId +
      '?autoplay=1&mute=' + (muted ? '1' : '0') + '&playsinline=1&rel=0&enablejsapi=1';
    frame.title = game.name + ' Official Trailer';
    frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    frame.allowFullscreen = true;
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.style.cssText = 'width:100%;height:100%;border:0;display:block';
    trailerFrameWrap.replaceChildren(frame);
    fallback.href = 'https://www.youtube.com/watch?v=' + videoId;
    soundButton.textContent = muted ? '🔊 Unmute' : '🔇 Mute';
    trailerBox.hidden = false;
    trailerLink.textContent = '▼ Hide Game Trailer';
    return true;
  }
  soundButton.addEventListener('click', () => {
    trailerMuted = !trailerMuted;
    sendTrailerCommand(trailerMuted ? 'mute' : 'unMute');
    if (!trailerMuted) sendTrailerCommand('playVideo');
    soundButton.textContent = trailerMuted ? '🔊 Unmute' : '🔇 Mute';
  });
  stopButton.addEventListener('click', stopTrailer);
  trailerLink.addEventListener('click', event => {
    if (!currentGame) return;
    if (!trailerVideoId(currentGame.trailerUrl)) return; // Search link fallback.
    event.preventDefault();
    if (!trailerBox.hidden) { stopTrailer(); return; }
    playTrailer(currentGame, true);
    trailerBox.scrollIntoView({behavior:'smooth',block:'nearest'});
  });
  // Analytics V3: Record each actual details-popup opening in Firestore.
  // Tracking is independent of the popup, so failures never block customers.
  let analyticsDbPromise;
  function getAnalyticsDb() {
    if (!analyticsDbPromise) {
      analyticsDbPromise = Promise.all([
        import('https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js')
      ]).then(([firebaseApp, firestore]) => {
        const config = {
          apiKey: 'AIzaSyDYxovJjUSbgiAPLbsNPpcUbrSCISnejqY',
          authDomain: 'jdigitalrental.firebaseapp.com',
          projectId: 'jdigitalrental',
          storageBucket: 'jdigitalrental.firebasestorage.app',
          messagingSenderId: '611741872259',
          appId: '1:611741872259:web:01b3c2bec73d078999ebb6'
        };
        const app = firebaseApp.getApps().find(a => a.name === '[DEFAULT]') || firebaseApp.initializeApp(config);
        return { db: firestore.getFirestore(app), firestore };
      }).catch(error => {
        analyticsDbPromise = null; // Permit retry on a later opening.
        throw error;
      });
    }
    return analyticsDbPromise;
  }

  function recordGameDetailView(game) {
    try {
      const rawId = String(game?.id || game?.gameId || game?.name || '').trim();
      const gameId = rawId.toLowerCase()
        .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
      if (!gameId) return;
      const key = 'jdrSessionIdV3';
      let sessionId = sessionStorage.getItem(key);
      if (!sessionId || sessionId.length < 16 || sessionId.length > 100) {
        sessionId = crypto.randomUUID();
        sessionStorage.setItem(key, sessionId);
      }
      getAnalyticsDb().then(({ db, firestore }) =>
        firestore.addDoc(firestore.collection(db, 'gameDetailViews'), {
          gameId,
          sessionId,
          createdAt: firestore.serverTimestamp()
        })
      ).catch(error => console.warn('Game detail analytics unavailable:', error));
    } catch (error) {
      console.warn('Game detail analytics unavailable:', error);
    }
  }

  // V10.0: render only public enabled offers. All access and payment remain admin-confirmed.
  const access = document.createElement('section');
  access.id = 'jdr10Access'; access.hidden = true;
  $('jdrDetailsPrices').insertAdjacentElement('afterend',access);
  let offerKey = '';
  function liveGame() {
    if (!currentGame) return null;
    if (typeof jdr10Latest !== 'function') return currentGame;
    if (currentGame.status === 'upcoming') return currentGame;
    return jdr10Latest(currentGame);
  }
  function refreshAccess(reset=false) {
    const game = liveGame();
    const offers = typeof jdr10Offers === 'function' ? jdr10Offers(game) : [];
    const key = JSON.stringify([game?.id,offers]);
    if (!reset && offerKey === key) return;
    offerKey = key;
    access.replaceChildren(); access.hidden = !offers.length;
    if (!offers.length) return;
    const node = (tag,text,cls) => { const el=document.createElement(tag); if(text!==undefined)el.textContent=text; if(cls)el.className=cls; return el; };
    access.append(node('div','ONE-TIME PAYMENT','jdr10-kicker'),node('h3','♛ Permanent Access'),node('p','An alternative to regular rental plans, with no scheduled rental expiry. Access is subject to platform rules and admin confirmation; no game ownership or guaranteed lifetime access.'));
    const grid=node('div',undefined,'jdr10-offers');
    for (const offer of offers) {
      const tile=node('div',undefined,'jdr10-offer');
      tile.append(node('strong',offer.slot==='trophy'?'🏆 Trophy':'🎮 Non-Trophy'),node('b',peso(offer.price)),node('small',offer.soldOut?'Sold Out':offer.available?'Check availability with admin':'Currently unavailable'));
      grid.append(tile);
    }
    access.append(grid);
    const eligible=offers.filter(o=>o.available&&!o.soldOut);
    const toggle=node('button',eligible.length?'Inquire About Permanent Access ↗':'No slots currently available');toggle.type='button';toggle.disabled=!eligible.length;access.append(toggle);
    const form=node('form');form.hidden=true;
    form.innerHTML='<label for="jdr10BuyerName">Your name</label><input id="jdr10BuyerName" autocomplete="name" maxlength="100" required placeholder="First and last name"><label for="jdr10BuyerSlot">Account type</label><select id="jdr10BuyerSlot" required><option value="">Choose a slot</option></select><button type="submit">Prepare Inquiry</button>';
    const select=form.querySelector('select');
    for(const o of eligible){const opt=node('option',(o.slot==='trophy'?'Trophy':'Non-Trophy')+' — '+peso(o.price));opt.value=o.slot;select.append(opt);}
    const result=node('div');result.hidden=true;
    const label=node('label','Copy this message and send it to our official Facebook Page.');label.htmlFor='jdr10InquiryText';
    const message=node('textarea');message.id='jdr10InquiryText';message.readOnly=true;
    const copy=node('button','Copy Inquiry');copy.type='button';
    const fb=node('a','Open Facebook Page ↗','jdr10-facebook');fb.href='https://www.facebook.com/share/1DajrF4mTy/';fb.target='_blank';fb.rel='noopener noreferrer';
    const status=node('p','','jdr10-status');status.setAttribute('role','status');
    result.append(label,message,copy,fb,status);form.append(result);access.append(form,node('p','Inquiry only — not a reservation or payment. Do not pay until JDigitalsRental confirms the exact slot, final price and access terms.','jdr10-note'));
    toggle.onclick=()=>{form.hidden=!form.hidden;toggle.setAttribute('aria-expanded',String(!form.hidden));if(!form.hidden)form.querySelector('input').focus();};toggle.setAttribute('aria-expanded','false');
    form.addEventListener('input',()=>{result.hidden=true;message.value='';status.textContent='';});
    const currentOffer=()=>{const fresh=liveGame();return typeof jdr10Offers==='function'?jdr10Offers(fresh).find(o=>o.slot===select.value&&o.available&&!o.soldOut):null;};
    let preparedPrice;
    const stillValid=()=>{const fresh=currentOffer();return !!fresh&&fresh.price===preparedPrice&&message.value!=='';};
    form.onsubmit=e=>{e.preventDefault();const fresh=currentOffer(),name=form.querySelector('input').value.trim();if(!name||!fresh){refreshAccess(true);return;}preparedPrice=fresh.price;message.value=`Hi JDigitalsRental! 👑\n\nI would like to inquire about Permanent Access.\n\nName: ${name}\nGame: ${liveGame().name}\nAccount Type: ${fresh.slot==='trophy'?'Trophy':'Non-Trophy'}\nListed Price: ${peso(fresh.price)} (one-time)\n\nPlease confirm the actual available slot, final price and access terms before payment. Thank you!`;result.hidden=false;status.textContent='Inquiry prepared. Nothing has been reserved or sent.';};
    copy.onclick=async()=>{if(!stillValid()){refreshAccess(true);return;}try{await navigator.clipboard.writeText(message.value);status.textContent='Copied! Open Facebook and paste into Messenger.';}catch{message.focus();message.select();status.textContent='Select and copy the message manually.';}};
    fb.onclick=e=>{if(!stillValid()){e.preventDefault();refreshAccess(true);}};
  }
  function refreshAvailability() {
    if(!overlay.classList.contains('open'))return;
    const game=liveGame(),rent=$('jdrDetailsRent');
    if(!game){rent.disabled=true;rent.textContent='Game unavailable';refreshAccess();return;}
    if(typeof availabilityHTML==='function')$('jdrDetailsAvailability').innerHTML=availabilityHTML(game,'trophy')+availabilityHTML(game,'nonTrophy');
    const sold=typeof jdr10AllSold==='function'&&jdr10AllSold(game);
    rent.disabled=sold;
    rent.textContent=sold?'Sold Out — No Rental Slots':typeof slotIsRented==='function'&&slotIsRented(game,'trophy')&&slotIsRented(game,'nonTrophy')?'Join Waiting List ↗':'Rent Now ↗';
    refreshAccess();
  }
  for(const event of ['firestoreGamesLoaded','jdr10CatalogUnavailable','offline','online'])window.addEventListener(event,refreshAvailability);

  function open(game) {
    if (!game) return;
    stopTrailer();
    currentGame = game;
    recordGameDetailView(game);
    previousFocus = document.activeElement;
    $('jdrDetailsTitle').textContent = escapeText(game.name);
    $('jdrDetailsGenre').textContent = [game.genre || game.type || 'PS5 Game', 'PS5 • Digital Rental'].join('  •  ');
    $('jdrDetailsDescription').textContent = game.description ||
      'Explore this PS5 title through JDigitalsRental. Choose your rental plan and account type to check pricing and availability.';
    setGallery(game);
    const availability = $('jdrDetailsAvailability');
    availability.innerHTML = '';
    if (typeof availabilityHTML === 'function') {
      availability.innerHTML = availabilityHTML(game, 'trophy') + availabilityHTML(game, 'nonTrophy');
    }
    const prices = typeof gamePrices === 'function' ? gamePrices(game) : {};
    const priceBox = $('jdrDetailsPrices');
    priceBox.replaceChildren(
      priceLine('📅 WEEKLY', prices.weeklyTrophy, prices.weeklyNonTrophy),
      priceLine('🎮 1 MONTH SINGLE GAME', prices.singleMonthlyTrophy, prices.singleMonthlyNonTrophy),
      priceLine('♾️ MONTHLY UNLI SWAP', prices.monthlyTrophy, prices.monthlyNonTrophy, 'unli')
    );
    const rented = typeof slotIsRented === 'function' && slotIsRented(game,'trophy') && slotIsRented(game,'nonTrophy');
    const sold = typeof jdr10AllSold === 'function' && jdr10AllSold(game);
    $('jdrDetailsRent').disabled = sold;
    $('jdrDetailsRent').textContent = sold ? 'Sold Out — No Rental Slots' : rented ? 'Join Waiting List ↗' : 'Rent Now ↗';
    refreshAccess(true);
    const trailer = $('jdrDetailsTrailer');
    const validTrailer = !!trailerVideoId(game.trailerUrl);
    trailer.href = validTrailer ? game.trailerUrl : 'https://www.youtube.com/results?search_query=' + encodeURIComponent(game.name + ' official game trailer');
    trailer.textContent = validTrailer ? '▶ Show Game Trailer' : '▶ Find Game Trailer ↗';
    overlay.classList.add('open');
    overlay.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    $('jdrDetailsClose').focus();
    // Trailer loads only after a customer taps Show Game Trailer.
  }
  function close() {
    stopTrailer();
    overlay.classList.remove('open');
    overlay.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    access.replaceChildren(); access.hidden=true; offerKey=''; currentGame=null;
    previousFocus?.focus?.();
  }
  $('jdrDetailsClose').addEventListener('click', close);
  overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
  document.addEventListener('keydown', event => {
    if (!overlay.classList.contains('open')) return;
    if (event.key === 'Escape') close();
    if (event.key === 'Tab') {
      const focusable = [...overlay.querySelectorAll('button,a[href],input,select,textarea')].filter(el => !el.disabled && el.getClientRects().length);
      if (!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length-1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
  function findGame(card) {
    const name = card.querySelector('.game-info h3')?.textContent?.trim();
    if (!name) return null;
    const allGames = typeof games !== 'undefined' && Array.isArray(games) ? games : [];
    const upcoming = Array.isArray(window.upcomingGames) ? window.upcomingGames : [];
    return [...allGames, ...upcoming].find(game => game.name === name) || null;
  }
  document.addEventListener('click', event => {
    const cover = event.target.closest('#gameGrid .cover-wrap, #upcomingGames .cover-wrap');
    if (!cover || event.target.closest('.mega-favorite, button, a')) return;
    const game = findGame(cover.closest('.game-card'));
    if (game) open(game);
  });
  // Add accessible keyboard opening to dynamically rendered covers.
  for (const gridId of ['gameGrid','upcomingGames']) {
    const grid = $(gridId);
    if (!grid) continue;
    const makeAccessible = () => grid.querySelectorAll('.cover-wrap').forEach(cover => {
      cover.tabIndex = 0;
      cover.setAttribute('role','button');
      cover.setAttribute('aria-label', 'View game details');
    });
    new MutationObserver(makeAccessible).observe(grid,{childList:true});
    makeAccessible();
    grid.addEventListener('keydown', event => {
      if (!['Enter',' '].includes(event.key) || !event.target.matches('.cover-wrap')) return;
      event.preventDefault();
      const game = findGame(event.target.closest('.game-card'));
      if (game) open(game);
    });
  }
  $('jdrDetailsRent').addEventListener('click', () => {
    if (!currentGame) return;
    const game = liveGame();
    if(!game || (typeof jdr10AllSold==='function'&&jdr10AllSold(game))) { refreshAvailability(); return; }
    close();
    if (typeof openRentalModal === 'function' && !(Array.isArray(window.upcomingGames) && window.upcomingGames.some(g => g.name === game.name))) {
      openRentalModal(game);
    } else {
      // Upcoming games retain their existing reservation flow.
      const card = [...document.querySelectorAll('#upcomingGames .game-card')].find(el => el.querySelector('h3')?.textContent?.trim() === game.name);
      card?.querySelector('.reserve-slot-button')?.click();
    }
  });
})();
