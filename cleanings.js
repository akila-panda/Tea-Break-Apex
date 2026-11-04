/* Cleanings Da Savana: daily attendance → fair breakfast/lunch cleanup rotation.
   Independent of Tea Break; rotation and repairs run in Supabase functions (supabase/cleanings.sql). */
(function(){
  var SUPABASE_URL = 'https://mnqokzuuucdvgjpskbva.supabase.co';
  var SUPABASE_KEY = 'sb_publishable_h4nFLOnQesH7Vd-BnyJw2A_nxuCCG9g';
  var AV_COLORS = ['#D8171E','#2B6CB0','#2F855A','#B7791F','#6B46C1','#C05621',
                   '#00838F','#B83280','#4A5568','#2C7A7B','#9C4221','#5A67D8'];
  var PAGE = 30;

  var db = null, started = false;
  var people = [];      // active team, alphabetical (same order as Tea Break, so avatar colours match)
  var row = null;       // today's cleanup_days row
  var local = null;     // attendance edits not yet confirmed by the server
  var hist = [], histLimit = PAGE, hasMore = false;
  var day = today(), seq = 0, saveT, saving = null;

  function today(){
    var t = new Date(), p = function(n){ return (n < 10 ? '0' : '') + n; };
    return t.getFullYear() + '-' + p(t.getMonth()+1) + '-' + p(t.getDate());
  }
  function $(id){ return document.getElementById(id); }
  function esc(s){
    return String(s).replace(/[&<>"']/g, function(c){
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
    });
  }
  function person(id){ for(var i=0;i<people.length;i++) if(people[i].id === id) return people[i]; return null; }
  function avatar(p, name){
    var i = p ? people.indexOf(p) : -1;
    var color = i < 0 ? '#4A5568' : AV_COLORS[i % AV_COLORS.length];
    var inner = p && p.photo_url ? '<img src="'+esc(p.photo_url)+'" alt="">' : esc((name || '?').charAt(0).toUpperCase());
    return '<span class="av" style="--av:'+color+'" aria-hidden="true">'+inner+'</span>';
  }
  function att(){ return local || (row ? row.attendees : []); }
  var noteT;
  function note(msg){
    var n = $('cl-note'); n.textContent = msg;
    clearTimeout(noteT); noteT = setTimeout(function(){ n.textContent = ''; }, 4000);
  }

  /* ---------- page ---------- */
  function mount(){
    $('clean').innerHTML =
      '<div class="head"><h1 class="disp">Cleanings Da Savana</h1><p class="date" id="cl-date"></p></div>' +
      '<section aria-label="Attendance">' +
        '<div class="cl-h disp"><h2>Who’s eating today</h2><span id="cl-count"></span></div>' +
        '<div class="cl-bulk"><button type="button" class="switch" id="cl-all">Select all</button>' +
        '<button type="button" class="switch" id="cl-none">Clear all</button></div>' +
        '<div class="people" id="cl-people"><div class="msg">Loading the team…</div></div>' +
      '</section>' +
      '<button type="button" class="btn primary disp cl-gen" id="cl-gen">Generate today’s assignments</button>' +
      '<p class="note" id="cl-note" aria-live="polite" style="padding:8px 2px 0"></p>' +
      '<div class="cl-duty" aria-live="polite"><div class="duty" id="cl-b"></div><div class="duty" id="cl-l"></div></div>' +
      '<section class="ticket" aria-label="History"><div class="ticket-h disp"><h2>History</h2></div>' +
        '<div id="cl-hist"></div><button type="button" class="btn quiet disp cl-more" id="cl-more" hidden>Show more</button></section>';
    $('cl-all').onclick = function(){ setAtt(people.map(function(p){ return p.id; })); };
    $('cl-none').onclick = function(){ setAtt([]); };
    $('cl-gen').onclick = generate;
    $('cl-more').onclick = function(){ histLimit += PAGE; loadHist(); };
  }

  function render(){
    $('cl-date').textContent = new Date().toLocaleDateString(undefined,{weekday:'long',day:'numeric',month:'long'});
    var a = att(), box = $('cl-people');
    if(people.length){
      box.innerHTML = '';
      people.forEach(function(p){
        var on = a.indexOf(p.id) >= 0;
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'person' + (on ? ' has' : '');
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.innerHTML = avatar(p, p.name) + '<span class="pn disp">'+esc(p.name)+'</span><span class="ps">'+(on ? 'Eating' : '')+'</span>';
        b.onclick = function(){
          var next = att().slice(), i = next.indexOf(p.id);
          if(i >= 0) next.splice(i, 1); else next.push(p.id);
          setAtt(next);
        };
        box.appendChild(b);
      });
    }
    $('cl-count').textContent = a.length + ' eating';

    var done = !!(row && row.generated_at);
    var gen = $('cl-gen');
    gen.textContent = done ? 'Assignments ready' : 'Generate today’s assignments';
    gen.disabled = done || !a.length || !row;

    duty('cl-b', 'Breakfast cleanup', row && row.breakfast_id, row && row.breakfast_name);
    duty('cl-l', 'Lunch cleanup', row && row.lunch_id, row && row.lunch_name);
    renderHist();
  }
  function duty(id, label, pid, name){
    var el = $(id);
    el.classList.toggle('has', !!pid);
    el.innerHTML = '<div class="k disp">'+label+'</div>' + (pid
      ? avatar(person(pid), name) + '<div class="nm disp">'+esc(name || '?')+'</div>'
      : '<div class="empty">'+(att().length ? 'Not generated yet' : 'No one eating')+'</div>');
  }
  function renderHist(){
    var box = $('cl-hist');
    if(!hist.length){ box.innerHTML = '<div class="none">No previous assignments yet.</div>'; }
    else box.innerHTML = '<table class="hist"><thead><tr><th>Date</th><th>Breakfast</th><th>Lunch</th></tr></thead><tbody>' +
      hist.map(function(h){
        var d = new Date(h.day + 'T00:00:00').toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short'});
        return '<tr><td>'+esc(d)+'</td><td>'+esc(h.breakfast_name || '—')+'</td><td>'+esc(h.lunch_name || '—')+'</td></tr>';
      }).join('') + '</tbody></table>';
    $('cl-more').hidden = !hasMore;
  }

  /* ---------- server calls ---------- */
  function took(res){
    if(res.error){ note('Couldn’t reach the database. Check your connection.'); return false; }
    return true;
  }
  function loadToday(){
    return db.rpc('cleanup_today', {p_day:day}).then(function(res){ if(took(res)){ row = res.data; render(); } });
  }
  function loadHist(){
    return db.from('cleanup_days').select('day,breakfast_name,lunch_name')
      .lt('day', day).not('generated_at', 'is', null)
      .order('day', {ascending:false}).limit(histLimit + 1)
      .then(function(res){
        if(!took(res)) return;
        hasMore = res.data.length > histLimit;
        hist = res.data.slice(0, histLimit);
        renderHist();
      });
  }

  // attendance: show instantly, save after a short pause; the server repairs assignments
  function setAtt(ids){
    local = ids; render();
    clearTimeout(saveT);
    saveT = setTimeout(save, 400);
  }
  function save(){
    if(!local) return Promise.resolve();
    var mine = ++seq;
    saving = db.rpc('cleanup_set_attendance', {p_day:day, p_att:local}).then(function(res){
      if(!took(res)) return;
      row = res.data;
      if(mine === seq) local = null;
      render();
    });
    return saving;
  }
  function generate(){
    $('cl-gen').disabled = true;
    clearTimeout(saveT);
    save().then(function(){
      return db.rpc('cleanup_generate', {p_day:day});
    }).then(function(res){
      if(took(res)){ row = res.data; render(); }
    });
  }

  function start(){
    if(started) return;
    started = true;
    db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
    mount();
    db.from('people').select('id,name,photo_url').eq('active', true).order('name').then(function(res){
      if(!took(res)) return;
      people = res.data;
      render();
    });
    loadToday(); loadHist();
    db.channel('cleanup-live')
      .on('postgres_changes', {event:'*', schema:'public', table:'cleanup_days'}, function(){
        if(local) return;                       // our own edit is in flight; its response will render
        loadToday(); loadHist();
      }).subscribe();
    setInterval(function(){
      if(today() === day) return;
      day = today(); row = null; local = null; histLimit = PAGE;
      loadToday(); loadHist();
    }, 30000);
  }

  /* ---------- section tabs ---------- */
  var tabs = document.querySelectorAll('.modnav button');
  function show(mod){
    document.body.setAttribute('data-mod', mod);
    $('tea').hidden = mod !== 'tea';
    $('clean').hidden = mod !== 'clean';
    Array.prototype.forEach.call(tabs, function(b){ b.setAttribute('aria-selected', b.getAttribute('data-mod') === mod ? 'true' : 'false'); });
    if(mod === 'clean') start();
  }
  Array.prototype.forEach.call(tabs, function(b){
    b.onclick = function(){
      var mod = b.getAttribute('data-mod');
      history.replaceState(null, '', mod === 'clean' ? '#cleanings' : location.pathname + location.search);
      show(mod); window.scrollTo(0, 0);
    };
  });
  show(location.hash === '#cleanings' ? 'clean' : 'tea');
})();
