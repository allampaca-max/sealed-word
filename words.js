/* 봉투에 넣을 단어 (고유명사가 아닌 명사). [한국어, English] 짝.
 * 한국어로 뜻이 둘로 갈리는 말(차·배·다리·밤·눈·말·벌…)은 넣지 않았다.
 */
(function (root) {
  'use strict';
  root.SW_WORDS = [
    // 자연·날씨
    ['바다', 'sea'], ['산', 'mountain'], ['강', 'river'], ['사막', 'desert'], ['숲', 'forest'], ['섬', 'island'],
    ['화산', 'volcano'], ['폭포', 'waterfall'], ['동굴', 'cave'], ['하늘', 'sky'], ['구름', 'cloud'], ['무지개', 'rainbow'],
    ['번개', 'lightning'], ['태풍', 'typhoon'], ['눈사람', 'snowman'], ['안개', 'fog'], ['별', 'star'], ['보름달', 'full moon'],
    ['태양', 'sun'], ['지진', 'earthquake'], ['빙하', 'glacier'], ['노을', 'sunset'], ['그림자', 'shadow'], ['모래', 'sand'],
    ['바위', 'rock'], ['꽃', 'flower'], ['나무', 'tree'], ['씨앗', 'seed'], ['불', 'fire'], ['얼음', 'ice'], ['연기', 'smoke'],
    ['바람', 'wind'], ['거품', 'bubble'], ['깃털', 'feather'],
    // 동물
    ['고양이', 'cat'], ['강아지', 'puppy'], ['호랑이', 'tiger'], ['펭귄', 'penguin'], ['코끼리', 'elephant'], ['기린', 'giraffe'],
    ['상어', 'shark'], ['고래', 'whale'], ['독수리', 'eagle'], ['부엉이', 'owl'], ['거북이', 'turtle'], ['개미', 'ant'],
    ['꿀벌', 'honeybee'], ['나비', 'butterfly'], ['거미', 'spider'], ['뱀', 'snake'], ['문어', 'octopus'], ['원숭이', 'monkey'],
    ['토끼', 'rabbit'], ['여우', 'fox'], ['곰', 'bear'], ['늑대', 'wolf'], ['얼룩말', 'zebra'], ['닭', 'chicken'],
    ['돼지', 'pig'], ['공룡', 'dinosaur'], ['낙타', 'camel'], ['앵무새', 'parrot'], ['해파리', 'jellyfish'], ['달팽이', 'snail'],
    // 음식
    ['수박', 'watermelon'], ['바나나', 'banana'], ['딸기', 'strawberry'], ['복숭아', 'peach'], ['라면', 'ramen'], ['피자', 'pizza'],
    ['초콜릿', 'chocolate'], ['커피', 'coffee'], ['빵', 'bread'], ['치즈', 'cheese'], ['아이스크림', 'ice cream'], ['케이크', 'cake'],
    ['꿀', 'honey'], ['소금', 'salt'], ['설탕', 'sugar'], ['계란', 'egg'], ['우유', 'milk'], ['팝콘', 'popcorn'],
    ['도시락', 'lunchbox'], ['와인', 'wine'], ['버섯', 'mushroom'], ['고추', 'chili pepper'], ['감자', 'potato'], ['당근', 'carrot'],
    ['레몬', 'lemon'], ['사탕', 'candy'], ['국수', 'noodles'], ['만두', 'dumpling'], ['햄버거', 'hamburger'], ['김치', 'kimchi'],
    ['떡', 'rice cake'], ['수프', 'soup'],
    // 물건
    ['우산', 'umbrella'], ['거울', 'mirror'], ['시계', 'clock'], ['열쇠', 'key'], ['안경', 'eyeglasses'], ['가방', 'bag'],
    ['의자', 'chair'], ['침대', 'bed'], ['양초', 'candle'], ['사다리', 'ladder'], ['망치', 'hammer'], ['가위', 'scissors'],
    ['연필', 'pencil'], ['지우개', 'eraser'], ['책', 'book'], ['지도', 'map'], ['나침반', 'compass'], ['카메라', 'camera'],
    ['냉장고', 'refrigerator'], ['텔레비전', 'television'], ['컴퓨터', 'computer'], ['로봇', 'robot'], ['풍선', 'balloon'], ['인형', 'doll'],
    ['왕관', 'crown'], ['반지', 'ring'], ['목걸이', 'necklace'], ['모자', 'hat'], ['장갑', 'gloves'], ['신발', 'shoes'],
    ['양말', 'socks'], ['넥타이', 'necktie'], ['담요', 'blanket'], ['베개', 'pillow'], ['칫솔', 'toothbrush'], ['비누', 'soap'],
    ['수건', 'towel'], ['바늘', 'needle'], ['자물쇠', 'padlock'], ['동전', 'coin'], ['지갑', 'wallet'], ['주사위', 'dice'],
    ['트로피', 'trophy'], ['깃발', 'flag'], ['기타', 'guitar'], ['피아노', 'piano'], ['바이올린', 'violin'], ['마이크', 'microphone'],
    ['헤드폰', 'headphones'], ['전구', 'light bulb'], ['배터리', 'battery'], ['자석', 'magnet'], ['망원경', 'telescope'], ['현미경', 'microscope'],
    ['달력', 'calendar'], ['꽃병', 'vase'], ['숟가락', 'spoon'], ['젓가락', 'chopsticks'], ['칼', 'knife'], ['냄비', 'pot'],
    ['가면', 'mask'], ['방패', 'shield'], ['화살', 'arrow'], ['퍼즐', 'puzzle'], ['보물', 'treasure'], ['폭탄', 'bomb'],
    ['신문', 'newspaper'], ['일기', 'diary'], ['알약', 'pill'], ['쓰레기', 'trash'], ['플라스틱', 'plastic'], ['신호등', 'traffic light'],
    ['우체통', 'mailbox'], ['바코드', 'barcode'], ['스마트폰', 'smartphone'], ['비밀번호', 'password'], ['인터넷', 'internet'], ['사진', 'photograph'],
    // 장소·탈것
    ['학교', 'school'], ['병원', 'hospital'], ['공항', 'airport'], ['도서관', 'library'], ['박물관', 'museum'], ['시장', 'market'],
    ['놀이공원', 'amusement park'], ['극장', 'theater'], ['감옥', 'prison'], ['등대', 'lighthouse'], ['터널', 'tunnel'], ['정원', 'garden'],
    ['우주', 'outer space'], ['식당', 'restaurant'], ['호텔', 'hotel'], ['수영장', 'swimming pool'], ['동물원', 'zoo'], ['농장', 'farm'],
    ['공장', 'factory'], ['은행', 'bank'], ['무덤', 'grave'], ['궁전', 'palace'], ['엘리베이터', 'elevator'], ['부엌', 'kitchen'],
    ['다락방', 'attic'], ['기차', 'train'], ['비행기', 'airplane'], ['자전거', 'bicycle'], ['잠수함', 'submarine'], ['로켓', 'rocket'],
    ['헬리콥터', 'helicopter'], ['버스', 'bus'], ['택시', 'taxi'], ['오토바이', 'motorcycle'], ['열기구', 'hot-air balloon'], ['썰매', 'sled'],
    ['구급차', 'ambulance'], ['지하철', 'subway'],
    // 사람
    ['의사', 'doctor'], ['경찰', 'police officer'], ['소방관', 'firefighter'], ['요리사', 'chef'], ['선생님', 'teacher'], ['화가', 'painter'],
    ['가수', 'singer'], ['탐정', 'detective'], ['마술사', 'magician'], ['해적', 'pirate'], ['왕', 'king'], ['공주', 'princess'],
    ['우주비행사', 'astronaut'], ['농부', 'farmer'], ['군인', 'soldier'], ['광대', 'clown'], ['도둑', 'thief'], ['천사', 'angel'],
    ['유령', 'ghost'], ['마녀', 'witch'], ['거인', 'giant'], ['아기', 'baby'], ['할머니', 'grandmother'], ['이웃', 'neighbor'],
    // 추상
    ['행복', 'happiness'], ['사랑', 'love'], ['우정', 'friendship'], ['자유', 'freedom'], ['평화', 'peace'], ['전쟁', 'war'],
    ['꿈', 'dream'], ['기억', 'memory'], ['시간', 'time'], ['비밀', 'secret'], ['거짓말', 'lie'], ['진실', 'truth'],
    ['용기', 'courage'], ['두려움', 'fear'], ['질투', 'jealousy'], ['희망', 'hope'], ['행운', 'luck'], ['운명', 'fate'],
    ['정의', 'justice'], ['침묵', 'silence'], ['그리움', 'longing'], ['약속', 'promise'], ['실수', 'mistake'], ['성공', 'success'],
    ['실패', 'failure'], ['지혜', 'wisdom'], ['상상', 'imagination'], ['호기심', 'curiosity'], ['외로움', 'loneliness'], ['분노', 'anger'],
    ['축제', 'festival'], ['휴가', 'vacation'], ['생일', 'birthday'], ['결혼식', 'wedding'], ['졸업', 'graduation'], ['여행', 'journey'],
    ['모험', 'adventure'], ['경쟁', 'competition'], ['선물', 'gift'], ['소문', 'rumor'], ['전설', 'legend'], ['수수께끼', 'riddle'],
    ['마법', 'magic'], ['음악', 'music'], ['역사', 'history'], ['과학', 'science'], ['돈', 'money'], ['건강', 'health'],
    ['잠', 'sleep'], ['아침', 'morning'], ['한밤중', 'midnight'], ['겨울', 'winter'], ['여름', 'summer'], ['가을', 'autumn'],
    ['주말', 'weekend'], ['숙제', 'homework'], ['시험', 'exam'], ['월급', 'salary'], ['세금', 'tax'], ['감기', 'common cold'],
    ['눈물', 'tears'], ['웃음', 'laughter'], ['목소리', 'voice'], ['심장', 'heart'], ['손가락', 'finger'], ['머리카락', 'hair'],
    ['이빨', 'tooth'], ['뼈', 'bone'], ['피', 'blood'], ['땀', 'sweat'], ['춤', 'dance'], ['노래', 'song'],
    ['축구', 'soccer'], ['야구', 'baseball'], ['체스', 'chess'], ['마라톤', 'marathon'], ['영화', 'movie'], ['광고', 'advertisement'],
  ];
})(typeof window !== 'undefined' ? window : this);
