/* SG2 – jadro bez zavislosti (WASM aj natívne). Formatu sa tykaju: segmenty, permutacia, stlpce kodu, vyber bitov. Ceny a smer su vec zapisu. */
#include <stdint.h>
#include <stddef.h>
typedef uint8_t u8; typedef uint16_t u16; typedef uint32_t u32; typedef uint64_t u64;
#define X(n) __attribute__((export_name(n),visibility("default")))
#define H 7
#define S 128
#define INF 0x40000000u
#ifdef __wasm__
void*memset(void*d,int c,size_t n){u8*p=d;while(n--)*p++=c;return d;} void*memcpy(void*d,const void*s,size_t n){u8*p=d;const u8*q=s;while(n--)*p++=*q++;return d;}
extern u8 __heap_base;
X("heap") u32 heap(void){return (u32)&__heap_base;}
#endif
static const u8 TAB[32]={117,67,89,79,119,83,109,73,77,111,105,93,125,99,103,71,91,127,95,81,75,65,121,107,69,115,85,87,123,97,113,101};
static inline u32 col(u32 j){return TAB[j&31];}
/* Fisher-Yates zostupne nad 0..n-1; ks = prud u32 (little endian). Vrati pocet pouzitych slov alebo 0, ak nestacili. */
X("perm") u32 perm(u32*p,u32 n,const u32*ks,u32 k){u32 u=0;for(u32 i=0;i<n;i++)p[i]=i;
  for(u32 i=n;i>1;i--){u32 lim=(0u-i)%i,x;do{if(u>=k)return 0;x=ks[u++];}while(x<lim);u32 j=x%i,t=p[i-1];p[i-1]=p[j];p[j]=t;}return u?u:1;}
/* x: 0/1, rho: cena >=1, y: vystup 0/1; path: n*16 B. n<=2^20, m<=n. 0=OK */
X("stc_embed") int stc_embed(const u8*x,const u16*rho,u32 n,const u8*msg,u32 m,u8*y,u8*path){
  u32 A[S],B[S],*a=A,*b=B;for(int s=0;s<S;s++)a[s]=INF;a[0]=0;u32 k=0;
  for(u32 i=0;i<m;i++){u32 e=(u32)((u64)n*(i+1)/m),lim=(m-i>=H)?S-1:(1u<<(m-i))-1,mn=INF;
    for(int s=0;s<S;s++)if(a[s]<mn)mn=a[s];for(int s=0;s<S;s++)a[s]=a[s]>=INF?INF:a[s]-mn;
    for(u32 j=0;k<e;k++,j++){u32 c=col(j)&lim,c0=x[k]?rho[k]:0,c1=x[k]?0:rho[k];u32 t[S];
      for(int s=0;s<S;s++){u32 v=a[s^c]+c1,q=a[s]+c0;t[s]=v<q;b[s]=v<q?v:q;}
      u8*p=path+(size_t)k*16;for(int q=0;q<16;q++){u32 z=0;for(int r=0;r<8;r++)z|=t[q*8+r]<<r;p[q]=(u8)z;}
      u32*w=a;a=b;b=w;}
    for(int s=0;s<S/2;s++)b[s]=a[(s<<1)|msg[i]];for(int s=S/2;s<S;s++)b[s]=INF;u32*w=a;a=b;b=w;}
  if(a[0]>=INF)return 1;u32 s=0;k=n;
  for(u32 i=m;i-->0;){u32 st=(u32)((u64)n*i/m),lim=(m-i>=H)?S-1:(1u<<(m-i))-1;s=(s<<1)|msg[i];
    while(k>st){k--;u32 t=path[(size_t)k*16+(s>>3)]>>(s&7)&1;y[k]=t;if(t)s^=col(k-st)&lim;}}
  return s?2:0;}
X("stc_extract") void stc_extract(const u8*y,u32 n,u32 m,u8*msg){u32 s=0,k=0;for(u32 i=0;i<m;i++){u32 e=(u32)((u64)n*(i+1)/m);for(u32 j=0;k<e;k++,j++)if(y[k])s^=col(j);msg[i]=s&1;s>>=1;}}
/* Ceny (HILL v celych cislach, sucet cez R,G,B). tmp: (3+3+15+2)*w u32. */
static inline int cl(int v,int n){return v<0?0:v>=n?n-1:v;}
X("costs") void costs(const u8*px,int w,int h,u16*out,u32*tmp){
  u32*D=tmp/*3 riadky x 3 kanaly |r|*/,*I=tmp+9*w/*15 riadkov inv*/,*C=tmp+24*w;for(int x=0;x<w;x++)C[x]=0;
  int have=-1000; /* posledny |r| riadok v kruhu D podla y mod 3 */
  #define DR(y,c) (D+((((y)%3)*3+(c))*w))
  int done=-1;
  for(int yy=-7;yy<h+7;yy++){int y=cl(yy,h);u32*I0=I+((yy+15*1000)%15)*w; if(yy>=8-0){for(int x=0;x<w;x++)C[x]-=I0[x];}
    if(yy>0&&yy<h||yy==-7){ /* novy riadok inv; okrajove opakovania sa kopiruju */
      for(int q=(y==0?0:y+1);q<=cl(y+1,h);q++)if(q>done){done=q;const u8*a=px+(size_t)cl(q-1,h)*w*4,*b=px+(size_t)q*w*4,*d=px+(size_t)cl(q+1,h)*w*4;
        for(int c=0;c<3;c++){u32*o=DR(q,c);for(int x=0;x<w;x++){int l=cl(x-1,w)*4+c,m=x*4+c,r=cl(x+1,w)*4+c;int v=2*(a[m]+b[l]+b[r]+d[m])-a[l]-a[r]-d[l]-d[r]-4*b[m];o[x]=v<0?-v:v;}}}
      for(int x=0;x<w;x++)I0[x]=0;
      for(int c=0;c<3;c++){u32*p=DR(cl(y-1,h),c),*q=DR(y,c),*r=DR(cl(y+1,h),c);
        for(int x=0;x<w;x++){int l=cl(x-1,w),g=cl(x+1,w);I0[x]+=(1u<<20)/(1+p[l]+p[x]+p[g]+q[l]+q[x]+q[g]+r[l]+r[x]+r[g]);}}
    }else{u32*P=I+((yy-1+15*1000)%15)*w;for(int x=0;x<w;x++)I0[x]=P[x];}
    for(int x=0;x<w;x++)C[x]+=I0[x];
    int oy=yy-7;if(oy>=0&&oy<h){u32 s=0;for(int x=-7;x<=7;x++)s+=C[cl(x,w)];u16*o=out+(size_t)oy*w;for(int x=0;x<w;x++){o[x]=(u16)(1+(s>>14));s+=C[cl(x+8,w)]-C[cl(x-7,w)];}}}
}
