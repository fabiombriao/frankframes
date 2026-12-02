// FrankFrames — proprietário. Ver LICENSE na raiz.

/** Compõe em RGB o vídeo e um fundo sólido, com dados locais a cada quadro. */
export function videoBaseOpacityShader(frames: ReadonlyArray<{ opacity: number; color: readonly number[]; x?:number; y?:number }>): string {
  if (!frames.length || frames.some(({opacity,color,x=0,y=0})=>!Number.isFinite(opacity) || opacity<0 || opacity>1 || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x)>1_000_000 || Math.abs(y)>1_000_000 || color.length!==3 || color.some(value=>!Number.isFinite(value) || value<0 || value>255)))
    throw new RangeError('E_VIDEO_OPACITY: sequência de fundo inválida');
  const bufferLength=frames.length*2,data=Buffer.alloc(bufferLength*16);
  frames.forEach(({opacity,color,x=0,y=0},index)=>{for(let channel=0;channel<3;channel++)data.writeFloatLE(color[channel]!/255,index*32+channel*4);data.writeFloatLE(opacity,index*32+12);data.writeFloatLE(x,index*32+16);data.writeFloatLE(y,index*32+20);});
  return `//!BUFFER opacity_data
//!VAR vec4 values[${bufferLength}]
//!STORAGE
${data.toString('hex')}

//!HOOK MAIN
//!BIND HOOKED
//!BIND opacity_data
vec4 hook() {
    int index = clamp(frame - 1, 0, ${frames.length-1});
    vec4 value = values[index * 2];
    vec2 p = HOOKED_pos - values[index * 2 + 1].xy * HOOKED_pt;
    if (any(lessThan(p, vec2(0.0))) || any(greaterThanEqual(p, vec2(1.0)))) return vec4(value.rgb, 1.0);
    vec4 video = HOOKED_tex(p);
    return vec4(mix(value.rgb, video.rgb, value.a * video.a), 1.0);
}
`;
}
