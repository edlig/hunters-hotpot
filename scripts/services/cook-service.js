import { SocketService } from "./socket-service.js";

export class CookService {
  static async consumeIngredients(cookActor, selectedItems, requiredWeight, essId) {
    const EPS = 1e-6;
    let weightToConsume = requiredWeight;
    const deletes = [];
    const updates = [];

    for (const sel of selectedItems) {
      if (weightToConsume <= EPS) break;
      const item = cookActor.items.get(sel.id);
      if (!item) continue;

      const w = Number(item.system?.weight?.value || 0);
      const q = Number(item.system?.quantity || 1);
      if (q <= 0) continue;

      if (sel.u) {
        deletes.push(item.id);
        weightToConsume = Math.max(0, Number((weightToConsume - w * q).toFixed(6)));
      } else if (w <= EPS) {
        if (q > 1) {
          updates.push({ _id: item.id, "system.quantity": q - 1 });
        } else {
          deletes.push(item.id);
        }
        weightToConsume = 0;
      } else {
        const itemsToConsume = Math.min(q, Math.ceil((weightToConsume - EPS) / w));
        if (itemsToConsume >= q) {
          deletes.push(item.id);
        } else {
          updates.push({ _id: item.id, "system.quantity": q - itemsToConsume });
        }
        weightToConsume = Math.max(0, Number((weightToConsume - itemsToConsume * w).toFixed(6)));
      }
    }

    if (essId && essId !== "none") {
      const essItem = cookActor.items.get(essId);
      if (essItem) {
        const q = Number(essItem.system?.quantity || 1);
        if (q > 1) {
          updates.push({ _id: essId, "system.quantity": q - 1 });
        } else {
          deletes.push(essId);
        }
      }
    }

    if (updates.length > 0) await cookActor.updateEmbeddedDocuments("Item", updates);
    if (deletes.length > 0) await cookActor.deleteEmbeddedDocuments("Item", deletes);
  }

  static generateEffectData(outcome, recipe, essDice, essFlat, dmgType, dominantType, specificStat, cookActor) {
    if (outcome === "ruined") {
      return {
        name: "🤢 Испорченная жижа (Отравление)",
        img: "icons/consumables/meat/steak-spoiled-yellow.webp",
        changes: [{ key: "system.traits.ci.value", mode: 2, value: "poisoned" }],
        duration: { seconds: 3600, startTime: game.time.worldTime },
        flags: { "hunters-hotpot": { isFood: true } }
      };
    }

    const changes = [];
    let nameSuffix = "";

    switch (recipe.effectKey) {
      case "bonusChecks":
        changes.push({ key: `system.abilities.${specificStat}.bonuses.check`, mode: 2, value: `+${essDice}` });
        nameSuffix = ` (${CONFIG.DND5E.abilities[specificStat]?.label || specificStat})`;
        break;

      case "bonusSaves":
        changes.push({ key: `system.abilities.${specificStat}.bonuses.save`, mode: 2, value: `+${essDice}` });
        nameSuffix = ` (${CONFIG.DND5E.abilities[specificStat]?.label || specificStat})`;
        break;

      case "bonusDamage":
        changes.push({ key: "system.rolls.damage.all.bonus", mode: 2, value: `+${essDice}[${dmgType}]` });
        nameSuffix = ` (${CONFIG.DND5E.damageTypes[dmgType]?.label || dmgType})`;
        break;

      case "drElement":
        changes.push({ key: `system.traits.dm.amount.${dmgType}`, mode: 2, value: `-${essFlat}` });
        nameSuffix = ` (${CONFIG.DND5E.damageTypes[dmgType]?.label || dmgType}) [-${essFlat} урона]`;
        break;

      case "maxHp":
        changes.push({ key: "system.attributes.hp.tempmax", mode: 2, value: `5*${essFlat}` });
        nameSuffix = ` [+${essFlat} ХП]`;
        break;
    }

    const durationSeconds = outcome === "positive" ? 57600 : 28800;

    return {
      name: `Сытость: ${recipe.name}${nameSuffix}`,
      img: recipe.img,
      description: recipe.desc,
      changes,
      duration: {
        seconds: durationSeconds,
        startTime: game.time.worldTime
      },
      flags: { "hunters-hotpot": { isFood: true } }
    };
  }

  static async applyEffectsToActors(actorIds, foodEffect) {
    if (!foodEffect || !actorIds?.length) return;

    const needsGM = actorIds.some(id => {
      const a = game.actors.get(id);
      return a && !a.isOwner;
    });
    if (needsGM && !game.users.activeGM) {
      ui.notifications.error("Hunters Hotpot | Чтобы накормить союзников, ГМ должен быть в сети. Все порции сохранены в инвентаре.");
      throw new Error("GM offline");
    }

    for (const id of actorIds) {
      const actor = game.actors.get(id);
      if (!actor) continue;

      if (actor.isOwner) {
        const oldIds = actor.effects
          .filter(e => e.getFlag("hunters-hotpot", "isFood"))
          .map(e => e.id);
        if (oldIds.length > 0) {
          await actor.deleteEmbeddedDocuments("ActiveEffect", oldIds);
        }
        await actor.createEmbeddedDocuments("ActiveEffect", [foundry.utils.deepClone(foodEffect)]);
      } else {
        await SocketService.applyFoodEffect(actor, foodEffect);
      }
    }
  }

  static async createLeftovers(cookActor, quantity, foodEffect, isRuined) {
    if (quantity <= 0 || !foodEffect) return [];
    const activityId = foundry.utils.randomID();

    const fEff = foundry.utils.deepClone(foodEffect);
    fEff._id = foundry.utils.randomID();
    fEff.transfer = false;
    fEff.flags = foundry.utils.mergeObject(fEff.flags || {}, {
      "hunters-hotpot": { isFood: true, refreshStartTimeOnCreate: true }
    });

    const itemData = {
      name: fEff.name,
      type: "consumable",
      img: fEff.img,
      system: {
        type: { value: "food" },
        quantity,
        weight: { value: 1, units: "lb" },
        description: { value: "<p>Остатки с привала. Теряют свойства через 1 час.</p>" },
        uses: { spent: 0, max: "1" },
        activities: {
          [activityId]: {
            type: "utility",
            name: "Съесть порцию",
            activation: { type: "action", value: 1 },
            target: { affix: false, prompt: true, type: "creature", value: 1 },
            consumption: { targets: [{ type: "itemUses", value: 1 }] },
            effects: [{ _id: fEff._id }]
          }
        }
      },
      effects: [fEff],
      flags: { "hunters-hotpot": { isLeftovers: true } }
    };

    return await cookActor.createEmbeddedDocuments("Item", [itemData]);
  }

  static async sendCookReport(ctx, fedNames, leftoversCount) {
    const isMasterpiece = ctx.outcome === "positive";
    const title = ctx.outcome === "ruined"
      ? "Стряпня испорчена!"
      : isMasterpiece
        ? `✨ Шедевр: ${ctx.recipe.name}`
        : `Приготовлено: ${ctx.recipe.name}`;

    const dmgLabel = CONFIG.DND5E.damageTypes[ctx.dmgType]?.label || ctx.dmgType;
    const statLabel = CONFIG.DND5E.abilities[ctx.specificStat]?.label || ctx.specificStat;

    let bonusBadge = "";
    if (ctx.outcome !== "ruined") {
      switch (ctx.recipe.effectKey) {
        case "maxHp": bonusBadge = `+${ctx.essFlat} Макс. ХП`; break;
        case "drElement": bonusBadge = `Снижение урона: ${ctx.essFlat} (${dmgLabel})`; break;
        case "bonusDamage": bonusBadge = `Урон: +${ctx.essDice} (${dmgLabel})`; break;
        case "bonusChecks": bonusBadge = `Проверки: +${ctx.essDice} (${statLabel})`; break;
        case "bonusSaves": bonusBadge = `Спасы: +${ctx.essDice} (${statLabel})`; break;
      }
    }

    const chatHtml = `
      <div style="border: 1px solid var(--color-border-light-tertiary, #cbd5e1); border-radius: 4px; background: var(--dnd5e-color-card-background, rgba(0,0,0,0.02)); padding: 8px; color: inherit;">
        <h3 style="margin: 0 0 6px; border-bottom: 1px solid #d97706; display: flex; align-items: center; gap: 8px;">
          <img src="${ctx.foodEffect.img}" style="width: 24px; height: 24px; border-radius:4px; border: none;">
          ${title}
        </h3>
        <div style="font-size: 11px; font-family: monospace; margin-bottom: 6px; color: #92400e;">
          Проверка: <b>${ctx.totalCheck}</b> (СЛ ${ctx.baseDC})<br>Формула: ${ctx.formulaStr}
        </div>
        ${ctx.outcome === "ruined"
          ? `<p style="margin: 0 0 6px; font-size: 12px; color:#dc2626;">Ядовитая жижа. Отравление на 1 час.</p>`
          : `<p style="margin: 0 0 6px; font-size: 12px;"><b>Ингредиенты:</b> ${ctx.ingredientsText}<br><b>Эффект:</b> ${ctx.recipe.desc}</p>
             <div style="margin-bottom: 8px;">
               <span style="background: #fef3c7; border: 1px solid #f59e0b; color: #b45309; padding: 2px 6px; border-radius: 4px; font-size: 11px; font-weight: bold;">
                 Мощность: ${bonusBadge}
               </span>
             </div>`
        }
        <div style="font-size: 12px; margin-top:8px;">
          <b>Поели:</b> ${fedNames.length > 0 ? fedNames.join(", ") : "<i>Никто не рискнул</i>"}<br>
          <b>Сохранено в инвентарь:</b> ${leftoversCount} порц.<br>
          ${isMasterpiece ? `<span style="color: #10b981; font-weight: bold;">Эффект сытости длится 16 часов!</span>` : ""}
        </div>
      </div>`;

    await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: ctx.cookActor }), content: chatHtml });
  }
}