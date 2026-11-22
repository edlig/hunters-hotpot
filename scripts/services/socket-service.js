export class SocketService {
  static SOCKET_NAME = "module.hunters-hotpot";
  static _pending = new Map();

  static init() {
    game.socket.on(this.SOCKET_NAME, (payload) => this._handleMessage(payload));
  }

  static async _handleMessage(payload) {
    // 1. Получили ответ на наш запрос
    if (payload.type === "response") {
      const req = this._pending.get(payload.requestId);
      if (!req) return;
      clearTimeout(req.timer);
      this._pending.delete(payload.requestId);

      if (payload.ok) req.resolve(payload.result);
      else req.reject(new Error(payload.error));
      return;
    }

    // 2. Получили запрос от игрока — обрабатывает ТОЛЬКО один активный ГМ
    if (payload.type === "request" && game.user.isActiveGM) {
      try {
        const result = await this._executeAction(payload.action, payload.data);
        game.socket.emit(this.SOCKET_NAME, {
          type: "response",
          requestId: payload.requestId,
          ok: true,
          result
        });
      } catch (err) {
        game.socket.emit(this.SOCKET_NAME, {
          type: "response",
          requestId: payload.requestId,
          ok: false,
          error: err.message
        });
      }
    }
  }

  static async executeAsGM(action, data = {}) {
    if (game.user.isGM) {
      return await this._executeAction(action, data);
    }

    if (!game.users.activeGM) {
      throw new Error("Hunters Hotpot | Для этого действия ГМ должен быть в сети!");
    }

    const requestId = foundry.utils.randomID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(requestId);
        reject(new Error("Hunters Hotpot | Превышено время ожидания ответа от ГМа."));
      }, 5000);

      this._pending.set(requestId, { resolve, reject, timer });
      game.socket.emit(this.SOCKET_NAME, { type: "request", requestId, action, data });
    });
  }

  static async _executeAction(action, data) {
    switch (action) {
      case "setFlag": {
        const doc = await fromUuid(data.uuid);
        if (!doc) return false;
        await doc.setFlag("hunters-hotpot", data.key, data.value);
        return true;
      }

      case "unsetFlag": {
        const doc = await fromUuid(data.uuid);
        if (!doc) return false;
        await doc.unsetFlag("hunters-hotpot", data.key);
        return true;
      }

      case "createEffect": {
        const doc = await fromUuid(data.uuid);
        if (!doc) return false;
        const exists = doc.effects.some(e => e.name === data.effectData.name);
        if (!exists) {
          await doc.createEmbeddedDocuments("ActiveEffect", [data.effectData]);
        }
        return true;
      }

      case "applyFoodEffect": {
        const doc = await fromUuid(data.uuid);
        if (!doc) return false;
        const oldIds = doc.effects
          .filter(e => e.getFlag("hunters-hotpot", "isFood"))
          .map(e => e.id);
        if (oldIds.length > 0) {
          await doc.deleteEmbeddedDocuments("ActiveEffect", oldIds);
        }
        await doc.createEmbeddedDocuments("ActiveEffect", [data.effectData]);
        return true;
      }

      default:
        throw new Error(`Неизвестная сокет-команда: ${action}`);
    }
  }

  // Удобные шорткаты
  static setFlag(doc, key, value) {
    return this.executeAsGM("setFlag", { uuid: doc.uuid, key, value });
  }

  static unsetFlag(doc, key) {
    return this.executeAsGM("unsetFlag", { uuid: doc.uuid, key });
  }

  static createEffect(doc, effectData) {
    return this.executeAsGM("createEffect", { uuid: doc.uuid, effectData });
  }

  static applyFoodEffect(doc, effectData) {
    return this.executeAsGM("applyFoodEffect", { uuid: doc.uuid, effectData });
  }
}