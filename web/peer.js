// Two tabs of one browser connect over WebRTC and sync the CRDT document.
// No STUN, no TURN, no signalling server: this proves nothing about NAT traversal.
const wanted = new URLSearchParams(location.search).get('lib');
const lib = ['automerge', 'custom'].includes(wanted) ? wanted : 'loro';
const { default: init, Room } = await import(`/glue/${lib}/wasm_${lib}.js`);
await init({ module_or_path: new URL(`/glue/${lib}/wasm_${lib}_bg.wasm`, location.href) });

const status = document.getElementById('status');
const log = (line) => (status.textContent += `${line}\n`);
const signals = new BroadcastChannel(`street-signal-${lib}`);
const me = crypto.getRandomValues(new BigUint64Array(1))[0] >> 1n;
let room = null;
let connection = null;
let channel = null;

const show = () => (document.getElementById('view').textContent = room?.view_text() ?? '');
const send = (data) => channel?.readyState === 'open' && channel.send(data);
const reasons = { TooLong: '文字太長', Full: '文件已滿', Frozen: '這一項停在計數上限，改不動' };
// A refused write throws and leaves the document as it was.
function write(action) {
  if (!room) return;
  try {
    action();
  } catch (error) {
    log(`寫入失敗：${reasons[error.message] ?? error.message}`);
    return;
  }
  send(room.snapshot());
  show();
}

function connect() {
  connection = new RTCPeerConnection({ iceServers: [] });
  connection.onicecandidate = (e) => e.candidate && signals.postMessage({ candidate: e.candidate.toJSON() });
  connection.onconnectionstatechange = () => log(`connection: ${connection.connectionState}`);
  connection.ondatachannel = (e) => attach(e.channel);
}

function attach(next) {
  channel = next;
  channel.binaryType = 'arraybuffer';
  channel.onopen = () => {
    log('datachannel: open');
    if (room) send(room.snapshot());
  };
  channel.onmessage = ({ data }) => {
    const bytes = new Uint8Array(data);
    try {
      if (room) room.import(bytes);
      else room = Room.join(bytes, me);
    } catch (error) {
      log(`匯入失敗：${error.message}`);
      return;
    }
    log(`received ${bytes.length} bytes`);
    show();
  };
}

signals.onmessage = async ({ data }) => {
  if (data.hello && room) {
    connect();
    attach(connection.createDataChannel('crdt'));
    await connection.setLocalDescription(await connection.createOffer());
    signals.postMessage({ offer: connection.localDescription.toJSON() });
  } else if (data.offer && !room && !connection) {
    connect();
    await connection.setRemoteDescription(data.offer);
    await connection.setLocalDescription(await connection.createAnswer());
    signals.postMessage({ answer: connection.localDescription.toJSON() });
  } else if (data.answer && room && connection) {
    await connection.setRemoteDescription(data.answer);
  } else if (data.candidate && connection?.remoteDescription) {
    await connection.addIceCandidate(data.candidate);
  }
};

document.getElementById('edit').onclick = () => write(() => room.add_segment(0, 1, 300));
document.getElementById('add-note').onclick = () => write(() => room.add_note(document.getElementById('note').value));

// The first tab creates the room (?host), the second one asks to join.
if (new URLSearchParams(location.search).has('host')) {
  room = Room.create(0x5eedn, 2000, me);
  room.add_segment(0, 0, 200);
  log(`host ready (${lib})`);
  show();
} else {
  log(`joining (${lib})`);
  signals.postMessage({ hello: true });
}
