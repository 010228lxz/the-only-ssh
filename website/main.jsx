// The three React Bits components are bundled for this page under docs/react-bits-license.txt.
import {createRoot} from 'react-dom/client';
import {useRef, useState} from 'react';
import GradientASCII from './GradientASCII';
import DecryptedText from './DecryptedText';
import Folder from './Folder';

const features = [
  ['Connections','#638aff','Review imported hosts or open a temporary session with Quick Connect.',[
    ['welcome','Choose a saved host from Welcome.'],['quick','Review a one-off connection.'],['edit-connection','Edit a host without opening another session.']]],
  ['Terminals','#9971ef','Make room for the shell, then pull up commands without leaving it.',[
    ['terminal','Keep the terminal full height.'],['commands','Search commands alongside split panes.'],['main-light','Dock files and metrics in the light workspace.']]],
  ['SFTP','#22ad9d','Move files between hosts and check the destination before you transfer.',[
    ['dual-pane','Browse two locations side by side.'],['sftp','Give SFTP its own tab.'],['transfer-recovery','Review paths and retry a failed transfer.']]],
  ['Compare & sync','#e58a4e','Inspect individual edits and preview folder changes before syncing.',[
    ['file-compare-dark','Read changed lines side by side.'],['folder-compare','Expand folders to inspect differences.'],['dry-run','Review a sync plan before writing files.']]],
  ['Server tools','#df689f','Follow resource usage, inspect containers and review broadcast targets.',[
    ['server-tools','Inspect Docker containers from Server Tools.'],['production-broadcast','Check production targets before sending a command.'],['main-dark','Monitor resource usage while editing remote files.']]],
  ['Customization','#549ad9','Highlight errors as they arrive, then tailor your theme and shortcuts.',[
    ['highlights','Try a highlight rule against sample output.'],['settings','Choose how the app and terminal look.'],['keybindings','Review and change keyboard shortcuts.']]]
];
const image = name => 'assets/'+name+'.png';
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
if (!reduce) {
  createRoot(document.querySelector('#ascii')).render(
    <GradientASCII colors={['#3927a3','#b397ff','#7f6cff','#458cff']} cellSize={15} density={0.92}
      gradientOpacity={0.62} speed={0.42} flow={0.36} dpr={1} intro={false} characters=" .:-+*/01#@" />);
  createRoot(document.querySelector('h1')).render(
    <><DecryptedText text="Your servers," animateOn="view" sequential speed={42}/>{' '}
    <em><DecryptedText text="one window." animateOn="view" sequential speed={65}/></em></>);
}
function Library(){
  const [active,setActive]=useState(-1);
  const [[group,index],select]=useState([0,0]);
  const viewer=useRef();
  const [title,,,photos]=features[group];
  const [file,caption]=photos[index];
  const move=step=>select([group,(index+step+photos.length)%photos.length]);
  function show(g,i){
    select([g,i]);
    viewer.current.showModal();
  }
  return <>
    {features.map(([name,color,description,shots],g)=>
      <section key={name} className="collection" style={{'--accent':color}}>
        <Folder label={name} color={color} size={0.79} draggable={false} zoomOnClick={false}
          open={active===g} onOpenChange={value=>setActive(value?g:-1)}
          intro={false} tilt={reduce?0:0.35} closeOnOutsideClick={false}
          onItemClick={(_,i)=>show(g,i)}>
          {shots.map(([key,text])=><img key={key} src={image(key)} alt={text} loading="lazy" draggable="false"/>)}
        </Folder>
        <h3>{name}</h3><p>{description}</p>
        <button className="browse" aria-label={'Browse '+name+' screenshots'} onClick={()=>{setActive(g);show(g,0)}}>View screenshots ↗</button>
      </section>)}
    <dialog className="gallery" ref={viewer} aria-label={title+' screenshots'} onKeyDown={e=>{
      if(e.key==='ArrowRight')move(1);
      if(e.key==='ArrowLeft')move(-1);
    }} onClick={e=>{if(e.target===viewer.current)viewer.current.close()}}>
      <div className="galleryRow"><strong>{title}</strong><span>{index+1} / {photos.length}</span>
      <button aria-label="Close screenshots" onClick={()=>viewer.current.close()}>×</button></div>
      <a href={image(file)} target="_blank" rel="noopener" aria-label="Open full-size screenshot"><img src={image(file)} alt={caption}/></a>
      <div className="galleryRow"><button aria-label="Previous screenshot" onClick={()=>move(-1)}>←</button>
      <span aria-live="polite">{caption}</span><button aria-label="Next screenshot" onClick={()=>move(1)}>→</button></div>
    </dialog>
  </>;
}
createRoot(document.querySelector('#folders')).render(<Library/>);
