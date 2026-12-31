import React, { useMemo, useState } from 'react';
import {
  Eye,
  EyeOff,
  GripVertical,
  Image as ImageIcon,
  Layers,
  Lock,
  PanelRightClose,
  Pencil,
  Square,
  Trash2,
  Type,
  Unlock,
} from 'lucide-react';
import { useI18n } from '../../shared/i18n';
import { studioStore, useStudioStore } from '../state/studioStore';
import { studioUndoStack } from '../state/undoStack';
import { LAYER_KIND_BY_ID, type LayerKind } from './catalog';
import { applyLayerTreeToScene, reconcileLayerTree } from './scene';
import { revokeImageLayerObjectUrl } from './persistence';
import {
  findLayer,
  layersTopmostFirst,
  removeLayer,
  renameLayer,
  reorderLayer,
  setLayerLocked,
  setLayerOpacity,
  setLayerVisible,
} from './tree';
import type { LayerNode, PageLayerTree } from './types';

const KIND_ICONS: Record<LayerKind, React.ComponentType<{ className?: string }>> = {
  background: Square,
  raster: Layers,
  image: ImageIcon,
  text: Type,
};

/** Props for the Studio Layers panel. */
export interface LayersPanelProps {
  /** Collapses the hosting Layers panel; omitted when the panel renders standalone. */
  onCollapse?: () => void;
}

/**
 * Minimal Studio Layers panel: topmost-first layer list with selection, show/hide,
 * lock, opacity, drag reorder, rename and delete. Layer properties live in the page
 * layer tree and are mirrored onto runtime text/image objects after each edit.
 *
 * @param props - Optional collapse callback for the hosting side panel.
 * @returns Layers panel element.
 */
export const LayersPanel: React.FC<LayersPanelProps> = ({ onCollapse }) => {
  const { t } = useI18n();
  const layerTree = useStudioStore((s) => s.layerTree);
  const textObjects = useStudioStore((s) => s.textObjects);
  const imageLayers = useStudioStore((s) => s.imageLayers);
  const selectedLayerId = useStudioStore((s) => s.selectedLayerId);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const reconciled = useMemo(
    () => reconcileLayerTree(layerTree, { textObjects, imageLayers }),
    [layerTree, textObjects, imageLayers]
  );
  const ordered = useMemo(() => layersTopmostFirst(reconciled), [reconciled]);
  const selectedNode = selectedLayerId ? findLayer(reconciled, selectedLayerId) : undefined;

  const applyTree = (nextTree: PageLayerTree): void => {
    const state = studioStore.getState();
    const scene = applyLayerTreeToScene(nextTree, {
      textObjects: state.textObjects,
      imageLayers: state.imageLayers,
    });
    studioStore.setState({
      layerTree: nextTree,
      textObjects: scene.textObjects,
      imageLayers: scene.imageLayers,
    });
  };

  const selectLayer = (node: LayerNode): void => {
    studioStore.setState({
      selectedLayerId: node.id,
      selectedTextId: node.kind === 'text' ? node.refId ?? null : null,
      selectedImageLayerId: node.kind === 'image' ? node.refId ?? null : null,
      editingTextId: null,
    });
  };

  const toggleVisible = (node: LayerNode): void => {
    applyTree(setLayerVisible(reconciled, node.id, !node.visible));
  };

  const toggleLocked = (node: LayerNode): void => {
    applyTree(setLayerLocked(reconciled, node.id, !node.locked));
  };

  const changeOpacity = (node: LayerNode, value: number): void => {
    if (node.locked) return;
    applyTree(setLayerOpacity(reconciled, node.id, value));
  };

  const startRename = (node: LayerNode): void => {
    if (node.locked) return;
    setRenamingId(node.id);
    setRenameValue(node.name);
  };

  const commitRename = (node: LayerNode): void => {
    if (node.locked) return;
    studioStore.setState({ layerTree: renameLayer(reconciled, node.id, renameValue) });
    setRenamingId(null);
  };

  const handleDelete = (node: LayerNode): void => {
    if (!LAYER_KIND_BY_ID[node.kind].deletable || node.locked) return;
    const state = studioStore.getState();

    if (node.kind === 'text' && node.refId) {
      const prev = [...state.textObjects];
      const next = state.textObjects.filter((obj) => obj.id !== node.refId);
      const beforeTree = reconcileLayerTree(state.layerTree, {
        textObjects: state.textObjects,
        imageLayers: state.imageLayers,
      });
      const nextTree = removeLayer(beforeTree, node.id);
      studioStore.setState({
        textObjects: next,
        layerTree: nextTree,
        selectedTextId: state.selectedTextId === node.refId ? null : state.selectedTextId,
        selectedLayerId: state.selectedLayerId === node.id ? null : state.selectedLayerId,
        editingTextId: state.editingTextId === node.refId ? null : state.editingTextId,
      });
      studioUndoStack.push({
        id: `delete-layer-${Date.now()}`,
        timestamp: Date.now(),
        description: t('studio.undo.deleteTextLayer'),
        textObjects: { before: prev, after: next },
        layerTree: { before: beforeTree, after: nextTree },
      });
      return;
    }

    if (node.kind === 'image' && node.refId) {
      const prev = [...state.imageLayers];
      const next = state.imageLayers.filter((layer) => layer.id !== node.refId);
      const beforeTree = reconcileLayerTree(state.layerTree, {
        textObjects: state.textObjects,
        imageLayers: state.imageLayers,
      });
      const nextTree = removeLayer(beforeTree, node.id);
      const removedLayer = state.imageLayers.find((layer) => layer.id === node.refId);
      studioStore.setState({
        imageLayers: next,
        layerTree: nextTree,
        selectedImageLayerId: state.selectedImageLayerId === node.refId ? null : state.selectedImageLayerId,
        selectedLayerId: state.selectedLayerId === node.id ? null : state.selectedLayerId,
      });
      if (removedLayer) revokeImageLayerObjectUrl(removedLayer.src);
      studioUndoStack.push({
        id: `delete-layer-${Date.now()}`,
        timestamp: Date.now(),
        description: t('studio.undo.deleteImageLayer'),
        imageLayers: { before: prev, after: next },
        layerTree: { before: beforeTree, after: nextTree },
      });
    }
  };

  const handleDragStart = (event: React.DragEvent<HTMLLIElement>, node: LayerNode): void => {
    if (node.locked) {
      event.preventDefault();
      return;
    }
    setDraggingId(node.id);
    event.dataTransfer?.setData('text/plain', node.id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (event: React.DragEvent<HTMLLIElement>): void => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  };

  const handleDrop = (event: React.DragEvent<HTMLLIElement>, target: LayerNode): void => {
    event.preventDefault();
    const draggedId = event.dataTransfer?.getData('text/plain') || draggingId;
    setDraggingId(null);
    if (!draggedId || draggedId === target.id) return;
    const draggedNode = findLayer(reconciled, draggedId);
    if (!draggedNode || draggedNode.locked) return;
    applyTree(reorderLayer(reconciled, draggedId, target.id));
  };

  return (
    <div className="flex flex-col h-full min-h-0 text-xs text-slate-200" data-testid="layers-panel">
      <div className="flex items-center justify-between px-1 pb-2 mb-2 border-b border-[#262a3b]">
        <span className="text-[11px] uppercase font-bold text-slate-400 tracking-wider">{t('studio.layers.title')}</span>
        <div className="flex items-center gap-1">
          <span className="text-[10px] text-[var(--color-studio-muted)]">{ordered.length}</span>
          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              aria-label={t('studio.layout.collapseRight')}
              title={t('studio.layout.collapseRight')}
              className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e85c82]"
            >
              <PanelRightClose className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <ul role="listbox" aria-label={t('studio.layers.listAria')} className="flex-1 min-h-0 overflow-y-auto space-y-1 pr-1">
        {ordered.map((node) => {
          const selected = node.id === selectedLayerId;
          const Icon = KIND_ICONS[node.kind];
          const definition = LAYER_KIND_BY_ID[node.kind];
          const isRenaming = renamingId === node.id;
          return (
            <li
              key={node.id}
              role="option"
              aria-selected={selected}
              data-layer-id={node.id}
              draggable={!isRenaming && !node.locked}
              onDragStart={(event) => handleDragStart(event, node)}
              onDragOver={handleDragOver}
              onDrop={(event) => handleDrop(event, node)}
              onDragEnd={() => setDraggingId(null)}
              onClick={() => selectLayer(node)}
              className={`group flex items-center gap-1.5 rounded-lg border px-1.5 py-1.5 cursor-pointer transition ${
                selected ? 'border-[#e85c82]/60 bg-[#d23360]/15' : 'border-transparent hover:bg-[#1c1f2e]'
              } ${draggingId === node.id ? 'opacity-50' : ''}`}
            >
              <span className="text-slate-500 shrink-0" aria-hidden="true">
                <GripVertical className="w-3.5 h-3.5" />
              </span>
              <button
                type="button"
                aria-label={t(node.visible ? 'studio.layers.hideAria' : 'studio.layers.showAria', { name: node.name })}
                title={t(node.visible ? 'studio.layers.hideTitle' : 'studio.layers.showTitle')}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleVisible(node);
                }}
                className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-[#262a3b] shrink-0"
              >
                {node.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                aria-label={t(node.locked ? 'studio.layers.unlockAria' : 'studio.layers.lockAria', { name: node.name })}
                title={t(node.locked ? 'studio.layers.unlockTitle' : 'studio.layers.lockTitle')}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleLocked(node);
                }}
                className={`p-0.5 rounded hover:bg-[#262a3b] shrink-0 ${
                  node.locked ? 'text-[#e85c82]' : 'text-slate-500 hover:text-white'
                }`}
              >
                {node.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
              </button>
              <Icon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              {isRenaming ? (
                <input
                  aria-label={t('studio.layers.layerNameAria')}
                  autoFocus
                  value={renameValue}
                  onChange={(event) => setRenameValue(event.target.value)}
                  onClick={(event) => event.stopPropagation()}
                  onBlur={() => commitRename(node)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitRename(node);
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      setRenamingId(null);
                    }
                  }}
                  className="min-w-0 flex-1 rounded border border-[#e85c82]/60 bg-[#090a0f] px-1 py-0.5 text-[11px] text-slate-100 outline-none"
                />
              ) : (
                <span
                  data-layer-name
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    startRename(node);
                  }}
                  title={t('studio.layers.renameHint')}
                  className={`min-w-0 flex-1 truncate text-[11px] ${
                    node.visible ? 'text-slate-200' : 'text-slate-500 line-through'
                  }`}
                >
                  {node.name}
                </span>
              )}
              {!isRenaming && (
                <button
                  type="button"
                  aria-label={t('studio.layers.renameAria', { name: node.name })}
                  title={t(node.locked ? 'studio.layers.unlockToRename' : 'studio.layers.renameTitle')}
                  disabled={node.locked}
                  onClick={(event) => {
                    event.stopPropagation();
                    startRename(node);
                  }}
                  className="p-0.5 rounded text-slate-500 hover:text-white hover:bg-[#262a3b] opacity-0 group-hover:opacity-100 focus:opacity-100 shrink-0 disabled:opacity-0"
                >
                  <Pencil className="w-3 h-3" />
                </button>
              )}
              {definition.deletable && (
                <button
                  type="button"
                  aria-label={t('studio.layers.deleteAria', { name: node.name })}
                  title={t(node.locked ? 'studio.layers.unlockToDelete' : 'studio.layers.deleteTitle')}
                  disabled={node.locked}
                  onClick={(event) => {
                    event.stopPropagation();
                    handleDelete(node);
                  }}
                  className="p-0.5 rounded text-slate-500 hover:text-[#e85c82] hover:bg-[#262a3b] shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {selectedNode && (
        <div className="mt-2 pt-2 border-t border-[#262a3b] space-y-1.5 shrink-0">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>{t('studio.common.opacity')}</span>
            <span className="font-mono text-slate-200">{Math.round(selectedNode.opacity * 100)}%</span>
          </div>
          <input
            type="range"
            aria-label={t('studio.layers.opacityAria')}
            min="0"
            max="1"
            step="0.05"
            value={selectedNode.opacity}
            disabled={selectedNode.locked}
            onChange={(event) => changeOpacity(selectedNode, Number(event.target.value))}
            className="w-full accent-[#e85c82] disabled:opacity-40 disabled:cursor-not-allowed"
          />
        </div>
      )}
    </div>
  );
};
